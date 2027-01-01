//! Client for OpenAI-compatible Chat Completions APIs and the Anthropic Messages API.

use std::error::Error;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use reqwest::{Client, Response};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::error::AppError;
use crate::settings::{LlmConfig, Provider, load_llm_config_by_id};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
// ponytail: total limit per request, streamed answers included; use a read timeout if 10 minutes is not enough
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
const ERROR_BODY_MAX_CHARS: usize = 300;
const DONE_MARKER: &str = "[DONE]";
const ANTHROPIC_VERSION: &str = "2026-10-21";
// Anthropic requires an output limit. The API expects long outputs to be streamed,
// so a request without streaming asks for less.
const ANTHROPIC_STREAM_MAX_TOKENS: u32 = 64_000;
const ANTHROPIC_COMPLETE_MAX_TOKENS: u32 = 16_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    System,
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: Role,
    pub content: String,
}

impl ChatMessage {
    pub fn new(role: Role, content: impl Into<String>) -> Self {
        Self {
            role,
            content: content.into(),
        }
    }
}

#[derive(Deserialize)]
struct ChatResponse {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: Message,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Message {
    content: Option<String>,
}

/// One `data:` event of a streamed answer.
#[derive(Deserialize)]
struct StreamChunk {
    choices: Vec<StreamChoice>,
}

#[derive(Deserialize)]
struct StreamChoice {
    delta: Delta,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Delta {
    content: Option<String>,
}

/// A non-streamed Anthropic answer.
#[derive(Deserialize)]
struct AnthropicResponse {
    content: Vec<ContentBlock>,
    stop_reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ContentBlock {
    Text {
        text: String,
    },
    /// Thinking and every other block type.
    #[serde(other)]
    Other,
}

/// The JSON of one `data:` line of a streamed Anthropic answer.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum AnthropicEvent {
    ContentBlockDelta {
        delta: BlockDelta,
    },
    MessageDelta {
        delta: MessageDelta,
    },
    MessageStop,
    Error {
        error: AnthropicError,
    },
    /// Ping, start and stop of a message or block, and event types the API adds later.
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum BlockDelta {
    TextDelta {
        text: String,
    },
    /// Thinking, signature and tool input deltas.
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct MessageDelta {
    stop_reason: Option<String>,
}

#[derive(Deserialize)]
struct AnthropicError {
    message: String,
}

enum StreamEvent {
    Text(String),
    Done,
    /// Comment, blank line, role-only chunk, a chunk without choices (Azure sends one first),
    /// or an Anthropic event without answer text.
    Skip,
}

/// The Azure base URL comes from the resource name (see `settings`), so Azure joins like OpenAI.
fn endpoint_url(provider: Provider, base_url: &str) -> String {
    let base_url = base_url.trim_end_matches('/');
    match provider {
        Provider::Openai | Provider::Azure => format!("{base_url}/chat/completions"),
        Provider::Anthropic => format!("{base_url}/messages"),
    }
}

fn request_body(model: &str, messages: &[ChatMessage], json_mode: bool) -> Value {
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if json_mode {
        body["response_format"] = json!({ "type": "json_object" });
    }
    body
}

/// The system messages become the top-level `system` text; the API has no system role.
// ponytail: no JSON mode for Anthropic: JSON comes from the prompt plus the callers' validate-and-retry;
// upgrade path is `output_config.format` with a JSON schema
fn anthropic_request_body(cfg: &LlmConfig, messages: &[ChatMessage], max_tokens: u32) -> Value {
    let system: Vec<&str> = messages
        .iter()
        .filter(|message| message.role == Role::System)
        .map(|message| message.content.as_str())
        .collect();
    let conversation: Vec<&ChatMessage> = messages
        .iter()
        .filter(|message| message.role != Role::System)
        .collect();
    let mut body = json!({
        "model": cfg.model,
        "messages": conversation,
        "max_tokens": max_tokens,
        "output_config": { "effort": cfg.effort },
        "stream": false,
    });
    if !system.is_empty() {
        body["system"] = json!(system.join("\n\n"));
    }
    body
}

/// Joins the error with its causes: reqwest keeps the useful part ("connection refused") in the source chain.
fn network_error(error: reqwest::Error) -> AppError {
    if error.is_timeout() {
        return AppError::Llm("Network error: the request timed out.".into());
    }
    let mut text = format!("Network error: {error}");
    let mut cause = error.source();
    while let Some(inner) = cause {
        text.push_str(&format!(": {inner}"));
        cause = inner.source();
    }
    AppError::Llm(text)
}

/// A retry with the same prompt would be cut off at the same place.
fn cut_off_error() -> AppError {
    AppError::Llm(
        "The model output was cut off because it reached the output limit. Use a model with a larger output limit or a smaller project.".into(),
    )
}

fn empty_answer_error() -> AppError {
    AppError::Llm("The LLM server returned an empty answer.".into())
}

/// An Anthropic stop reason that makes the answer unusable is an error.
fn check_stop_reason(stop_reason: Option<&str>) -> Result<(), AppError> {
    match stop_reason {
        Some("max_tokens") => Err(cut_off_error()),
        Some("refusal") => Err(AppError::Llm(
            "The model declined this request (stop reason: refusal). Try another model.".into(),
        )),
        _ => Ok(()),
    }
}

/// The OpenAI twin of `check_stop_reason`.
fn check_finish_reason(finish_reason: Option<&str>) -> Result<(), AppError> {
    match finish_reason {
        Some("length") => Err(cut_off_error()),
        Some("content_filter") => Err(AppError::Llm(
            "The content filter of the LLM server blocked the answer (finish reason: content_filter).".into(),
        )),
        _ => Ok(()),
    }
}

fn extract_content(body: &str) -> Result<String, AppError> {
    let response: ChatResponse = serde_json::from_str(body).map_err(|e| {
        AppError::Json(
            "Unexpected response from the LLM server (no chat completion)".into(),
            e,
        )
    })?;
    let choice = response
        .choices
        .into_iter()
        .next()
        .ok_or_else(|| AppError::Llm("The LLM server returned no choices.".into()))?;
    check_finish_reason(choice.finish_reason.as_deref())?;
    let content = choice.message.content.unwrap_or_default();
    if content.trim().is_empty() {
        return Err(empty_answer_error());
    }
    Ok(content)
}

/// Joins the text blocks of an Anthropic answer; thinking and other blocks are not part of it.
fn extract_anthropic_content(body: &str) -> Result<String, AppError> {
    let response: AnthropicResponse = serde_json::from_str(body).map_err(|e| {
        AppError::Json(
            "Unexpected response from the LLM server (no message)".into(),
            e,
        )
    })?;
    check_stop_reason(response.stop_reason.as_deref())?;
    let content: String = response
        .content
        .into_iter()
        .filter_map(|block| match block {
            ContentBlock::Text { text } => Some(text),
            ContentBlock::Other => None,
        })
        .collect();
    if content.trim().is_empty() {
        return Err(empty_answer_error());
    }
    Ok(content)
}

/// Decodes one line of a server-sent-events stream. An unusable finish reason is an error.
fn parse_stream_line(line: &str) -> Result<StreamEvent, AppError> {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return Ok(StreamEvent::Skip);
    };
    if data == DONE_MARKER {
        return Ok(StreamEvent::Done);
    }
    let chunk: StreamChunk = serde_json::from_str(data).map_err(|e| {
        AppError::Json(
            "Unexpected response from the LLM server (no chat completion chunk)".into(),
            e,
        )
    })?;
    let Some(choice) = chunk.choices.into_iter().next() else {
        return Ok(StreamEvent::Skip);
    };
    check_finish_reason(choice.finish_reason.as_deref())?;
    Ok(match choice.delta.content {
        Some(text) if !text.is_empty() => StreamEvent::Text(text),
        _ => StreamEvent::Skip,
    })
}

/// Decodes one line of an Anthropic server-sent-events stream. The `event:` lines are skipped:
/// the JSON of each `data:` line carries the same name in its `type` field.
fn parse_anthropic_stream_line(line: &str) -> Result<StreamEvent, AppError> {
    let Some(data) = line.strip_prefix("data:").map(str::trim) else {
        return Ok(StreamEvent::Skip);
    };
    let event: AnthropicEvent = serde_json::from_str(data).map_err(|e| {
        AppError::Json(
            "Unexpected response from the LLM server (no message event)".into(),
            e,
        )
    })?;
    match event {
        AnthropicEvent::ContentBlockDelta {
            delta: BlockDelta::TextDelta { text },
        } if !text.is_empty() => Ok(StreamEvent::Text(text)),
        AnthropicEvent::MessageDelta { delta } => {
            check_stop_reason(delta.stop_reason.as_deref()).map(|()| StreamEvent::Skip)
        }
        AnthropicEvent::MessageStop => Ok(StreamEvent::Done),
        AnthropicEvent::Error { error } => Err(AppError::Llm(format!(
            "The LLM server reported an error: {}",
            error.message
        ))),
        AnthropicEvent::ContentBlockDelta { .. } | AnthropicEvent::Other => Ok(StreamEvent::Skip),
    }
}

/// Collects bytes and hands out complete lines. A UTF-8 character can span two network chunks,
/// so bytes are decoded only after the whole line has arrived.
#[derive(Default)]
struct LineBuffer(Vec<u8>);

impl LineBuffer {
    fn push(&mut self, bytes: &[u8]) {
        self.0.extend_from_slice(bytes);
    }

    /// The next complete line without its line break.
    fn next_line(&mut self) -> Option<String> {
        let end = self.0.iter().position(|&byte| byte == b'\n')?;
        let line: Vec<u8> = self.0.drain(..=end).collect();
        Some(
            String::from_utf8_lossy(&line[..end])
                .trim_end_matches('\r')
                .to_string(),
        )
    }
}

/// One client for all requests, so that they share its connections. A failed build is not kept.
fn http_client() -> Result<&'static Client, AppError> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    // A redirect would carry the `api-key` or `x-api-key` header and the prompt to another host.
    let client = Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| AppError::Llm(format!("Cannot create the HTTP client: {e}")))?;
    Ok(CLIENT.get_or_init(|| client))
}

/// Posts `body` to the endpoint of the provider. A non-success status is an error that
/// carries the start of the server answer.
async fn post(cfg: &LlmConfig, body: &Value) -> Result<Response, AppError> {
    let request = http_client()?
        .post(endpoint_url(cfg.provider, &cfg.base_url))
        .json(body);
    let request = match cfg.provider {
        Provider::Azure => request.header("api-key", &cfg.api_key),
        Provider::Anthropic => request
            .header("x-api-key", &cfg.api_key)
            .header("anthropic-version", ANTHROPIC_VERSION),
        Provider::Openai if !cfg.api_key.is_empty() => request.bearer_auth(&cfg.api_key),
        Provider::Openai => request,
    };

    let response = request.send().await.map_err(network_error)?;
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = response.text().await.map_err(network_error)?;
    let excerpt: String = body.trim().chars().take(ERROR_BODY_MAX_CHARS).collect();
    Err(AppError::Llm(format!(
        "The LLM server answered HTTP {status}: {excerpt}"
    )))
}

/// Sends one request without streaming and returns the text of the answer.
/// Cancel-safe: nothing is spawned, so dropping the future drops the request.
pub async fn complete(
    cfg: &LlmConfig,
    system: &str,
    user: &str,
    json_mode: bool,
) -> Result<String, AppError> {
    let messages = [
        ChatMessage::new(Role::System, system),
        ChatMessage::new(Role::User, user),
    ];
    let request = match cfg.provider {
        Provider::Openai | Provider::Azure => request_body(&cfg.model, &messages, json_mode),
        Provider::Anthropic => {
            anthropic_request_body(cfg, &messages, ANTHROPIC_COMPLETE_MAX_TOKENS)
        }
    };
    let response = post(cfg, &request).await?;
    let body = response.text().await.map_err(network_error)?;
    match cfg.provider {
        Provider::Openai | Provider::Azure => extract_content(&body),
        Provider::Anthropic => extract_anthropic_content(&body),
    }
}

/// Sends the conversation as a streamed request. `on_delta` gets each piece of text as it
/// arrives; the result is the whole answer.
/// Cancel-safe: nothing is spawned, so dropping the future drops the request.
pub async fn stream(
    cfg: &LlmConfig,
    messages: &[ChatMessage],
    json_mode: bool,
    mut on_delta: impl FnMut(&str),
) -> Result<String, AppError> {
    let mut body = match cfg.provider {
        Provider::Openai | Provider::Azure => request_body(&cfg.model, messages, json_mode),
        Provider::Anthropic => anthropic_request_body(cfg, messages, ANTHROPIC_STREAM_MAX_TOKENS),
    };
    body["stream"] = json!(true);
    let parse_line = match cfg.provider {
        Provider::Openai | Provider::Azure => parse_stream_line,
        Provider::Anthropic => parse_anthropic_stream_line,
    };
    let mut response = post(cfg, &body).await?;

    let mut lines = LineBuffer::default();
    let mut answer = String::new();
    loop {
        let chunk = response.chunk().await.map_err(network_error)?;
        let ended = chunk.is_none();
        // At the end, a line break closes a last line that has none.
        lines.push(chunk.as_deref().unwrap_or(b"\n"));
        while let Some(line) = lines.next_line() {
            match parse_line(&line)? {
                StreamEvent::Text(text) => {
                    on_delta(&text);
                    answer.push_str(&text);
                }
                StreamEvent::Done => return finish_stream(answer),
                StreamEvent::Skip => {}
            }
        }
        if ended {
            return match cfg.provider {
                // Some OpenAI-compatible servers omit `[DONE]`.
                Provider::Openai | Provider::Azure => finish_stream(answer),
                // Anthropic always sends `message_stop`.
                Provider::Anthropic => Err(AppError::Llm(
                    "The answer is incomplete because the connection closed early.".into(),
                )),
            };
        }
    }
}

fn finish_stream(answer: String) -> Result<String, AppError> {
    if answer.trim().is_empty() {
        return Err(empty_answer_error());
    }
    Ok(answer)
}

#[tauri::command]
pub async fn test_connection(app: tauri::AppHandle, id: u32) -> Result<String, AppError> {
    let cfg = load_llm_config_by_id(&app, id).await?;
    let started = Instant::now();
    complete(
        &cfg,
        "you are a connection test",
        "reply with the word OK",
        false,
    )
    .await?;
    Ok(format!(
        "OK: {} answered in {:.1} s",
        cfg.model,
        started.elapsed().as_secs_f32()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Effort;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const OK_BODY: &str = r#"{"choices":[{"message":{"role":"assistant","content":"hello"}}]}"#;

    /// Serves one canned HTTP response. Returns the base URL and the raw request that arrived.
    async fn serve_once(
        status_line: &str,
        body: &str,
    ) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        let reply = format!(
            "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            socket.write_all(reply.as_bytes()).await.unwrap();
            socket.shutdown().await.unwrap();
            request
        });
        (base_url, server)
    }

    /// Serves a 200 answer in HTTP chunked encoding: each entry of `pieces` is one network chunk.
    /// Returns the base URL and the raw request that arrived.
    async fn serve_pieces(pieces: Vec<Vec<u8>>) -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let request = read_request(&mut socket).await;
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            for piece in pieces {
                socket
                    .write_all(format!("{:x}\r\n", piece.len()).as_bytes())
                    .await
                    .unwrap();
                socket.write_all(&piece).await.unwrap();
                socket.write_all(b"\r\n").await.unwrap();
                socket.flush().await.unwrap();
            }
            socket.write_all(b"0\r\n\r\n").await.unwrap();
            socket.shutdown().await.unwrap();
            request
        });
        (base_url, server)
    }

    async fn read_request(socket: &mut tokio::net::TcpStream) -> String {
        let mut received = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let read = socket.read(&mut chunk).await.unwrap();
            received.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&received);
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let length = head
                    .to_lowercase()
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")
                            .map(|v| v.trim().parse::<usize>().unwrap())
                    })
                    .unwrap_or(0);
                if body.len() >= length {
                    return text.into_owned();
                }
            }
            assert!(read > 0, "client closed before the request was complete");
        }
    }

    fn config(base_url: &str, api_key: &str) -> LlmConfig {
        LlmConfig {
            provider: Provider::Openai,
            base_url: base_url.into(),
            model: "test-model".into(),
            effort: Effort::High,
            api_key: api_key.into(),
        }
    }

    async fn call(
        status_line: &str,
        body: &str,
        api_key: &str,
        json_mode: bool,
    ) -> (Result<String, AppError>, String) {
        let (base_url, server) = serve_once(status_line, body).await;
        let result = complete(&config(&base_url, api_key), "be brief", "say hi", json_mode).await;
        (result, server.await.unwrap())
    }

    fn json_body(raw_request: &str) -> Value {
        let (_, body) = raw_request.split_once("\r\n\r\n").unwrap();
        serde_json::from_str(body).unwrap()
    }

    #[test]
    fn endpoint_urls_join_with_and_without_a_trailing_slash() {
        for (provider, path) in [
            (Provider::Openai, "chat/completions"),
            (Provider::Anthropic, "messages"),
        ] {
            for base_url in ["http://h/v1", "http://h/v1/"] {
                let url = endpoint_url(provider, base_url);
                assert_eq!(url, format!("http://h/v1/{path}"));
            }
        }
    }

    #[tokio::test]
    async fn posts_model_and_messages_to_chat_completions_and_returns_the_first_choice() {
        let (result, request) = call("200 OK", OK_BODY, "k", false).await;
        assert_eq!(result.unwrap(), "hello");
        assert!(
            request.starts_with("POST /v1/chat/completions HTTP/1.1"),
            "{request}"
        );
        // Exact match: no response_format without JSON mode.
        assert_eq!(
            json_body(&request),
            json!({
                "model": "test-model",
                "messages": [
                    { "role": "system", "content": "be brief" },
                    { "role": "user", "content": "say hi" },
                ],
                "stream": false,
            })
        );
    }

    #[tokio::test]
    async fn json_mode_adds_response_format() {
        let (_, request) = call("200 OK", OK_BODY, "k", true).await;
        assert_eq!(
            json_body(&request)["response_format"],
            json!({ "type": "json_object" })
        );
    }

    #[tokio::test]
    async fn sends_bearer_header_only_when_key_is_set() {
        let (_, with_key) = call("200 OK", OK_BODY, "secret", false).await;
        assert!(
            with_key
                .to_lowercase()
                .contains("authorization: bearer secret\r\n"),
            "{with_key}"
        );

        let (_, without_key) = call("200 OK", OK_BODY, "", false).await;
        assert!(
            !without_key.to_lowercase().contains("authorization"),
            "{without_key}"
        );
    }

    fn assert_azure_request(request: &str) {
        assert!(
            request.starts_with("POST /v1/chat/completions HTTP/1.1"),
            "{request}"
        );
        let lower = request.to_lowercase();
        assert!(lower.contains("api-key: secret\r\n"), "{request}");
        assert!(!lower.contains("authorization"), "{request}");
    }

    #[tokio::test]
    async fn azure_sends_api_key_header_and_no_authorization_header() {
        let (base_url, server) = serve_once("200 OK", OK_BODY).await;
        let cfg = LlmConfig {
            provider: Provider::Azure,
            ..config(&base_url, "secret")
        };
        let result = complete(&cfg, "be brief", "say hi", false).await;
        let request = server.await.unwrap();
        assert_eq!(result.unwrap(), "hello");
        assert_azure_request(&request);
    }

    #[tokio::test]
    async fn non_success_status_reports_code_and_first_300_chars_of_body() {
        let long_body = "x".repeat(500);
        let (result, _) = call("401 Unauthorized", &long_body, "k", false).await;
        let error = result.unwrap_err().to_string();
        assert!(error.contains("HTTP 401 Unauthorized"), "{error}");
        assert_eq!(error.matches('x').count(), 300);
    }

    #[tokio::test]
    async fn malformed_json_is_a_shape_error() {
        let (result, _) = call("200 OK", "<html>not json</html>", "k", false).await;
        assert!(
            result
                .unwrap_err()
                .to_string()
                .contains("Unexpected response")
        );
    }

    #[tokio::test]
    async fn empty_choices_and_empty_content_are_errors() {
        let (no_choices, _) = call("200 OK", r#"{"choices":[]}"#, "k", false).await;
        assert!(no_choices.unwrap_err().to_string().contains("no choices"));

        let empty = r#"{"choices":[{"message":{"content":""}}]}"#;
        let (empty_content, _) = call("200 OK", empty, "k", false).await;
        assert!(
            empty_content
                .unwrap_err()
                .to_string()
                .contains("empty answer")
        );
    }

    #[tokio::test]
    async fn answer_cut_off_by_the_output_limit_is_an_error() {
        let cut = r#"{"choices":[{"message":{"content":"{\"modules\":[{\"id\""},"finish_reason":"length"}]}"#;
        let (result, _) = call("200 OK", cut, "k", true).await;
        assert!(result.unwrap_err().to_string().contains("cut off"));

        let stopped = r#"{"choices":[{"message":{"content":"hello"},"finish_reason":"stop"}]}"#;
        let (result, _) = call("200 OK", stopped, "k", true).await;
        assert_eq!(result.unwrap(), "hello");
    }

    #[tokio::test]
    async fn answer_blocked_by_the_content_filter_is_an_error() {
        let blocked =
            r#"{"choices":[{"message":{"content":"partial"},"finish_reason":"content_filter"}]}"#;
        let (result, _) = call("200 OK", blocked, "k", false).await;
        assert!(result.unwrap_err().to_string().contains("content filter"));
    }

    #[tokio::test]
    async fn a_second_request_reuses_the_connection() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            // The last answer closes the connection, so the shared client does not keep it.
            for connection in ["keep-alive", "close"] {
                read_request(&mut socket).await;
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: {connection}\r\n\r\n{OK_BODY}",
                    OK_BODY.len()
                );
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        });
        let cfg = config(&base_url, "k");
        for _ in 0..2 {
            assert_eq!(complete(&cfg, "s", "u", false).await.unwrap(), "hello");
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn redirect_is_not_followed() {
        let (target_url, target) = serve_once("200 OK", OK_BODY).await;
        // The status line carries the Location header with it.
        let status = format!("307 Temporary Redirect\r\nLocation: {target_url}/chat/completions");
        let (result, _) = call(&status, "", "k", false).await;
        let error = result.unwrap_err().to_string();
        assert!(error.contains("HTTP 307"), "{error}");
        // A followed redirect is part of the call, so the target would have answered by now.
        assert!(!target.is_finished());
        target.abort();
    }

    #[tokio::test]
    async fn unreachable_server_is_a_network_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        drop(listener);
        let error = complete(&config(&base_url, ""), "s", "u", false)
            .await
            .unwrap_err()
            .to_string();
        assert!(error.starts_with("Network error"), "{error}");
    }

    fn event(content: &str) -> Vec<u8> {
        format!(
            "data: {}\n\n",
            json!({ "choices": [{ "delta": { "content": content } }] })
        )
        .into_bytes()
    }

    fn conversation() -> Vec<ChatMessage> {
        vec![
            ChatMessage::new(Role::System, "be brief"),
            ChatMessage::new(Role::User, "say hi"),
            ChatMessage::new(Role::Assistant, "hi"),
            ChatMessage::new(Role::User, "again"),
        ]
    }

    /// Runs `stream` against a server that sends `pieces`. Returns the result, the deltas
    /// and the raw request.
    async fn stream_call(
        pieces: Vec<Vec<u8>>,
        json_mode: bool,
    ) -> (Result<String, AppError>, Vec<String>, String) {
        provider_stream_call(Provider::Openai, pieces, json_mode).await
    }

    async fn provider_stream_call(
        provider: Provider,
        pieces: Vec<Vec<u8>>,
        json_mode: bool,
    ) -> (Result<String, AppError>, Vec<String>, String) {
        let (base_url, server) = serve_pieces(pieces).await;
        let cfg = LlmConfig {
            provider,
            ..config(&base_url, "k")
        };
        let mut deltas = Vec::new();
        let result = stream(&cfg, &conversation(), json_mode, |d| {
            deltas.push(d.to_string())
        })
        .await;
        (result, deltas, server.await.unwrap())
    }

    #[tokio::test]
    async fn stream_delivers_deltas_in_order_and_returns_the_full_text() {
        let role_only = b"data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n".to_vec();
        let no_choices = b"data: {\"choices\":[]}\n\n".to_vec();
        let two_events = [event("lo "), event("wor")].concat();
        let (result, deltas, _) = stream_call(
            vec![
                no_choices,
                role_only,
                event("hel"),
                two_events,
                event("ld"),
                b"data: [DONE]\n\n".to_vec(),
            ],
            false,
        )
        .await;
        assert_eq!(result.unwrap(), "hello world");
        assert_eq!(deltas, ["hel", "lo ", "wor", "ld"]);
    }

    #[tokio::test]
    async fn stream_request_has_stream_true_and_all_messages_in_order() {
        let (_, _, request) = stream_call(vec![event("hi")], false).await;
        assert!(
            request.starts_with("POST /v1/chat/completions HTTP/1.1"),
            "{request}"
        );
        assert_eq!(
            json_body(&request),
            json!({
                "model": "test-model",
                "messages": [
                    { "role": "system", "content": "be brief" },
                    { "role": "user", "content": "say hi" },
                    { "role": "assistant", "content": "hi" },
                    { "role": "user", "content": "again" },
                ],
                "stream": true,
            })
        );
    }

    #[tokio::test]
    async fn stream_json_mode_adds_response_format() {
        let (_, _, request) = stream_call(vec![event("hi")], true).await;
        let body = json_body(&request);
        assert_eq!(body["response_format"], json!({ "type": "json_object" }));
        assert_eq!(body["stream"], json!(true));
    }

    #[tokio::test]
    async fn stream_joins_a_line_and_a_character_split_across_chunks() {
        let line = event("h\u{e9}llo");
        // Split inside the two bytes of "é" and inside the JSON text.
        let cut = line.iter().position(|&b| b == 0xC3).unwrap() + 1;
        let (result, deltas, _) =
            stream_call(vec![line[..cut].to_vec(), line[cut..].to_vec()], false).await;
        assert_eq!(result.unwrap(), "h\u{e9}llo");
        assert_eq!(deltas, ["h\u{e9}llo"]);
    }

    #[tokio::test]
    async fn stream_ignores_everything_after_done() {
        let (result, deltas, _) = stream_call(
            vec![event("a"), b"data: [DONE]\n\n".to_vec(), event("late")],
            false,
        )
        .await;
        assert_eq!(result.unwrap(), "a");
        assert_eq!(deltas, ["a"]);
    }

    #[tokio::test]
    async fn stream_accepts_an_end_without_done_and_without_a_final_line_break() {
        let last = br#"data: {"choices":[{"delta":{"content":"b"}}]}"#.to_vec();
        let (result, _, _) = stream_call(vec![event("a"), last], false).await;
        assert_eq!(result.unwrap(), "ab");
    }

    #[tokio::test]
    async fn stream_cut_off_by_the_output_limit_is_an_error() {
        let cut = b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n".to_vec();
        let (result, _, _) = stream_call(vec![event("partial"), cut], false).await;
        assert!(result.unwrap_err().to_string().contains("cut off"));
    }

    #[tokio::test]
    async fn stream_blocked_by_the_content_filter_is_an_error() {
        let blocked =
            b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"content_filter\"}]}\n\n"
                .to_vec();
        let (result, _, _) = stream_call(vec![event("partial"), blocked], false).await;
        assert!(result.unwrap_err().to_string().contains("content filter"));
    }

    #[tokio::test]
    async fn stream_without_text_is_an_empty_answer_error() {
        let (result, _, _) = stream_call(vec![b"data: [DONE]\n\n".to_vec()], false).await;
        assert!(result.unwrap_err().to_string().contains("empty answer"));
        let (result, _, _) = stream_call(vec![event("  \n")], false).await;
        assert!(result.unwrap_err().to_string().contains("empty answer"));
    }

    #[tokio::test]
    async fn stream_with_malformed_json_is_a_shape_error() {
        let (result, _, _) = stream_call(vec![b"data: <html>\n\n".to_vec()], false).await;
        assert!(
            result
                .unwrap_err()
                .to_string()
                .contains("Unexpected response")
        );
    }

    #[tokio::test]
    async fn stream_reports_a_non_success_status_like_complete() {
        let (base_url, server) = serve_once("401 Unauthorized", &"x".repeat(500)).await;
        let result = stream(&config(&base_url, "k"), &conversation(), false, |_| {}).await;
        server.await.unwrap();
        let error = result.unwrap_err().to_string();
        assert!(error.contains("HTTP 401 Unauthorized"), "{error}");
        assert_eq!(error.matches('x').count(), 300);
    }

    #[tokio::test]
    async fn stream_azure_sends_api_key_header_and_no_authorization_header() {
        let (base_url, server) = serve_pieces(vec![event("ok")]).await;
        let cfg = LlmConfig {
            provider: Provider::Azure,
            ..config(&base_url, "secret")
        };
        let result = stream(&cfg, &conversation(), false, |_| {}).await;
        let request = server.await.unwrap();
        assert_eq!(result.unwrap(), "ok");
        assert_azure_request(&request);
    }

    /// Runs `complete` in JSON mode with the Anthropic provider and the `max` effort.
    async fn anthropic_call(status_line: &str, body: &str) -> (Result<String, AppError>, String) {
        let (base_url, server) = serve_once(status_line, body).await;
        let cfg = LlmConfig {
            provider: Provider::Anthropic,
            effort: Effort::Max,
            ..config(&base_url, "secret")
        };
        let result = complete(&cfg, "be brief", "say hi", true).await;
        (result, server.await.unwrap())
    }

    fn anthropic_answer(content: Value, stop_reason: &str) -> String {
        json!({ "content": content, "stop_reason": stop_reason }).to_string()
    }

    #[tokio::test]
    async fn anthropic_request_has_its_headers_and_a_top_level_system() {
        let ok = anthropic_answer(json!([{ "type": "text", "text": "hi" }]), "end_turn");
        let (result, request) = anthropic_call("200 OK", &ok).await;
        assert_eq!(result.unwrap(), "hi");
        assert!(
            request.starts_with("POST /v1/messages HTTP/1.1"),
            "{request}"
        );
        let lower = request.to_lowercase();
        assert!(lower.contains("x-api-key: secret\r\n"), "{request}");
        assert!(
            lower.contains(&format!("anthropic-version: {ANTHROPIC_VERSION}\r\n")),
            "{request}"
        );
        assert!(!lower.contains("authorization"), "{request}");
        // Exact match: also no response_format although JSON mode is on.
        assert_eq!(
            json_body(&request),
            json!({
                "model": "test-model",
                "system": "be brief",
                "messages": [{ "role": "user", "content": "say hi" }],
                "max_tokens": ANTHROPIC_COMPLETE_MAX_TOKENS,
                "output_config": { "effort": "max" },
                "stream": false,
            })
        );
    }

    #[tokio::test]
    async fn anthropic_complete_joins_text_blocks_and_skips_thinking() {
        let blocks = json!([
            { "type": "thinking", "thinking": "hmm", "signature": "s" },
            { "type": "text", "text": "hel" },
            { "type": "text", "text": "lo" },
        ]);
        let (result, _) = anthropic_call("200 OK", &anthropic_answer(blocks, "end_turn")).await;
        assert_eq!(result.unwrap(), "hello");
    }

    #[tokio::test]
    async fn anthropic_complete_reports_unusable_answers() {
        let text = json!([{ "type": "text", "text": "{\"modules\":" }]);
        let cases = [
            (anthropic_answer(text, "max_tokens"), "cut off"),
            (anthropic_answer(json!([]), "refusal"), "declined"),
            (anthropic_answer(json!([]), "end_turn"), "empty answer"),
            ("<html>not json</html>".to_string(), "Unexpected response"),
        ];
        for (body, expected) in cases {
            let (result, _) = anthropic_call("200 OK", &body).await;
            let error = result.unwrap_err().to_string();
            assert!(error.contains(expected), "{body}: {error}");
        }
    }

    fn anthropic_event(data: Value) -> Vec<u8> {
        let name = data["type"].as_str().unwrap();
        format!("event: {name}\ndata: {data}\n\n").into_bytes()
    }

    fn block_delta(delta: Value) -> Vec<u8> {
        anthropic_event(json!({ "type": "content_block_delta", "index": 0, "delta": delta }))
    }

    fn text_delta(text: &str) -> Vec<u8> {
        block_delta(json!({ "type": "text_delta", "text": text }))
    }

    fn message_delta(stop_reason: &str) -> Vec<u8> {
        anthropic_event(json!({
            "type": "message_delta",
            "delta": { "stop_reason": stop_reason },
            "usage": { "output_tokens": 5 },
        }))
    }

    #[tokio::test]
    async fn anthropic_stream_delivers_text_deltas_until_message_stop() {
        let events = vec![
            anthropic_event(json!({
                "type": "message_start",
                "message": { "id": "m", "role": "assistant", "content": [] },
            })),
            anthropic_event(json!({
                "type": "content_block_start",
                "index": 0,
                "content_block": { "type": "thinking", "thinking": "" },
            })),
            block_delta(json!({ "type": "thinking_delta", "thinking": "hmm" })),
            block_delta(json!({ "type": "signature_delta", "signature": "s" })),
            anthropic_event(json!({ "type": "ping" })),
            anthropic_event(json!({ "type": "future_event", "x": 1 })),
            [text_delta("hel"), text_delta("lo")].concat(),
            anthropic_event(json!({ "type": "content_block_stop", "index": 0 })),
            message_delta("end_turn"),
            anthropic_event(json!({ "type": "message_stop" })),
            text_delta("late"),
        ];
        let (result, deltas, request) =
            provider_stream_call(Provider::Anthropic, events, true).await;
        assert_eq!(result.unwrap(), "hello");
        assert_eq!(deltas, ["hel", "lo"]);
        assert!(
            request.starts_with("POST /v1/messages HTTP/1.1"),
            "{request}"
        );
        assert_eq!(
            json_body(&request),
            json!({
                "model": "test-model",
                "system": "be brief",
                "messages": [
                    { "role": "user", "content": "say hi" },
                    { "role": "assistant", "content": "hi" },
                    { "role": "user", "content": "again" },
                ],
                "max_tokens": ANTHROPIC_STREAM_MAX_TOKENS,
                "output_config": { "effort": "high" },
                "stream": true,
            })
        );
    }

    #[tokio::test]
    async fn anthropic_stream_reports_cut_off_refusal_and_error_events() {
        let error_event = anthropic_event(json!({
            "type": "error",
            "error": { "type": "overloaded_error", "message": "Overloaded" },
        }));
        let cases = [
            (message_delta("max_tokens"), "cut off"),
            (message_delta("refusal"), "declined"),
            (error_event, "The LLM server reported an error: Overloaded"),
            (b"data: <html>\n\n".to_vec(), "Unexpected response"),
        ];
        for (last, expected) in cases {
            let (result, _, _) =
                provider_stream_call(Provider::Anthropic, vec![text_delta("partial"), last], true)
                    .await;
            let error = result.unwrap_err().to_string();
            assert!(error.contains(expected), "{error}");
        }
    }

    #[tokio::test]
    async fn anthropic_stream_without_message_stop_is_an_incomplete_answer_error() {
        let events = vec![text_delta("partial"), message_delta("end_turn")];
        let (result, deltas, _) = provider_stream_call(Provider::Anthropic, events, false).await;
        assert_eq!(deltas, ["partial"]);
        let error = result.unwrap_err().to_string();
        assert!(error.contains("incomplete"), "{error}");
    }

    #[tokio::test]
    async fn anthropic_stream_reports_a_non_success_status_like_openai() {
        let (base_url, server) = serve_once("400 Bad Request", &"x".repeat(500)).await;
        let cfg = LlmConfig {
            provider: Provider::Anthropic,
            ..config(&base_url, "k")
        };
        let result = stream(&cfg, &conversation(), false, |_| {}).await;
        server.await.unwrap();
        let error = result.unwrap_err().to_string();
        assert!(error.contains("HTTP 400 Bad Request"), "{error}");
        assert_eq!(error.matches('x').count(), 300);
    }

    #[test]
    fn anthropic_body_joins_system_messages_and_omits_a_missing_system() {
        let cfg = config("https://h/v1", "k");
        let user = ChatMessage::new(Role::User, "hi");
        let two_systems = [
            ChatMessage::new(Role::System, "a"),
            ChatMessage::new(Role::System, "b"),
            ChatMessage::new(Role::User, "hi"),
        ];
        let body = anthropic_request_body(&cfg, &two_systems, 1);
        assert_eq!(body["system"], json!("a\n\nb"));
        assert_eq!(
            body["messages"],
            json!([{ "role": "user", "content": "hi" }])
        );
        let body = anthropic_request_body(&cfg, &[user], 1);
        assert!(body.get("system").is_none(), "{body}");
    }

    #[test]
    fn line_buffer_hands_out_only_complete_lines_and_trims_carriage_returns() {
        let mut lines = LineBuffer::default();
        lines.push(b"data: a\r\ndata: ");
        assert_eq!(lines.next_line().as_deref(), Some("data: a"));
        assert_eq!(lines.next_line(), None);
        lines.push(b"b\n\n");
        assert_eq!(lines.next_line().as_deref(), Some("data: b"));
        assert_eq!(lines.next_line().as_deref(), Some(""));
        assert_eq!(lines.next_line(), None);
    }

    #[test]
    fn line_buffer_decodes_a_character_split_across_pushes() {
        let bytes = "\u{e9}\n".as_bytes();
        let mut lines = LineBuffer::default();
        lines.push(&bytes[..1]);
        assert_eq!(lines.next_line(), None);
        lines.push(&bytes[1..]);
        assert_eq!(lines.next_line().as_deref(), Some("\u{e9}"));
    }

    #[test]
    fn chat_roles_are_lowercase_in_json() {
        let message = ChatMessage::new(Role::Assistant, "x");
        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            json!({ "role": "assistant", "content": "x" })
        );
        let parsed: ChatMessage =
            serde_json::from_value(json!({ "role": "user", "content": "y" })).unwrap();
        assert_eq!(parsed, ChatMessage::new(Role::User, "y"));
    }
}
