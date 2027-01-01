//! Background LLM operations: a registry of running operations, one cancel flag each, and the
//! events that tell the UI how each one goes.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::error::AppError;
use crate::llm::{self, ChatMessage};
use crate::settings::LlmConfig;

static OPS: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);

/// The running operations. `targets` holds the stores a running operation writes, so one store
/// has one writer.
#[derive(Default)]
struct Registry {
    cancel_flags: HashMap<u32, Arc<AtomicBool>>,
    targets: HashSet<String>,
}

impl Registry {
    fn register(&mut self, id: u32, target: Option<&str>) -> Result<Arc<AtomicBool>, AppError> {
        if self.cancel_flags.contains_key(&id) {
            return Err(AppError::Invalid(format!(
                "Operation {id} is already registered."
            )));
        }
        if let Some(target) = target
            && !self.targets.insert(target.to_owned())
        {
            return Err(AppError::Invalid(
                "This operation is already running.".into(),
            ));
        }
        let flag = Arc::new(AtomicBool::new(false));
        self.cancel_flags.insert(id, Arc::clone(&flag));
        Ok(flag)
    }

    fn release(&mut self, id: u32, target: Option<&str>) {
        self.cancel_flags.remove(&id);
        if let Some(target) = target {
            self.targets.remove(target);
        }
    }

    fn cancel(&self, id: u32) {
        if let Some(flag) = self.cancel_flags.get(&id) {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

fn registry() -> MutexGuard<'static, Registry> {
    // The registry holds plain collections, so a panic elsewhere leaves them consistent.
    OPS.lock().unwrap_or_else(PoisonError::into_inner)
}

#[tauri::command]
pub fn cancel_operation(op_id: u32) {
    registry().cancel(op_id);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    op_id: u32,
    stage: &'static str,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ChatDelta<'a> {
    op_id: u32,
    text: &'a str,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PromptStats {
    op_id: u32,
    files: usize,
    tokens: usize,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AnalysisProgress<'a> {
    op_id: u32,
    /// 1-based.
    index: u32,
    total: u32,
    module_name: &'a str,
}

/// The handle of one running operation: its events and its cancel flag. Cheap to clone.
#[derive(Clone)]
pub(crate) struct Op {
    app: AppHandle,
    id: u32,
    cancel_flag: Arc<AtomicBool>,
}

impl Op {
    pub(crate) fn progress(&self, stage: &'static str) {
        let _ = self.app.emit(
            "modules-progress",
            Progress {
                op_id: self.id,
                stage,
            },
        );
    }

    /// Streams the model answer to the UI as `chat-delta` events and returns the whole answer.
    /// Cancel drops the request.
    pub(crate) async fn stream(
        &self,
        cfg: &LlmConfig,
        messages: &[ChatMessage],
        json_mode: bool,
    ) -> Result<String, AppError> {
        tokio::select! {
            answer = llm::stream(cfg, messages, json_mode, |text| self.delta(text)) => answer,
            _ = self.cancelled() => Err(AppError::Cancelled),
        }
    }

    /// Streams a JSON answer until `validate` accepts it: an answer it rejects is retried once.
    /// A failed request and a cancel are not retried.
    pub(crate) async fn stream_valid<T>(
        &self,
        cfg: &LlmConfig,
        messages: &[ChatMessage],
        validate: impl Fn(&str) -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let mut retried = false;
        loop {
            self.progress(if retried { "Retrying" } else { "Calling model" });
            let answer = self.stream(cfg, messages, true).await?;
            self.progress("Validating");
            match validate(&answer) {
                Ok(value) => return Ok(value),
                Err(error) if retried => return Err(error),
                Err(_) => retried = true,
            }
        }
    }

    /// Sends one piece of the streamed model answer to the UI.
    fn delta(&self, text: &str) {
        let _ = self.app.emit(
            "chat-delta",
            ChatDelta {
                op_id: self.id,
                text,
            },
        );
    }

    /// Tells the UI the size of the prompt before the model call.
    pub(crate) fn prompt_stats(&self, files: usize, tokens: usize) {
        let _ = self.app.emit(
            "prompt-stats",
            PromptStats {
                op_id: self.id,
                files,
                tokens,
            },
        );
    }

    pub(crate) fn analysis_progress(&self, index: u32, total: u32, module_name: &str) {
        let _ = self.app.emit(
            "project-analysis-progress",
            AnalysisProgress {
                op_id: self.id,
                index,
                total,
                module_name,
            },
        );
    }

    /// Completes when the user cancels this operation.
    pub(crate) async fn cancelled(&self) {
        // ponytail: polling; use a Notify if 200 ms latency matters.
        while !self.cancel_flag.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }
}

/// Runs file and git work off the async runtime.
pub(crate) async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    run_blocking_as("File access did not finish", work).await
}

/// `run_blocking` with its own error text for work that ends without a result.
pub(crate) async fn run_blocking_as<T: Send + 'static>(
    unfinished: &'static str,
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| AppError::Platform(unfinished.into(), e.into()))?
}

/// Keeps an operation registered until dropped: released on return, early `?` and unwinding alike.
pub(crate) struct OpGuard {
    op: Op,
    target: Option<String>,
}

impl OpGuard {
    /// Fails when `op_id` is in use or another operation holds `target`.
    pub(crate) fn start(
        app: &AppHandle,
        op_id: u32,
        target: Option<String>,
    ) -> Result<Self, AppError> {
        let cancel_flag = registry().register(op_id, target.as_deref())?;
        Ok(Self {
            op: Op {
                app: app.clone(),
                id: op_id,
                cancel_flag,
            },
            target,
        })
    }

    pub(crate) fn op(&self) -> &Op {
        &self.op
    }
}

impl Drop for OpGuard {
    fn drop(&mut self) {
        registry().release(self.op.id, self.target.as_deref());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_id_is_rejected() {
        let mut registry = Registry::default();
        registry.register(1, None).unwrap();
        assert!(registry.register(1, None).is_err());
        registry.release(1, None);
        assert!(registry.register(1, None).is_ok());
    }

    #[test]
    fn busy_target_is_rejected_until_released() {
        let mut registry = Registry::default();
        registry.register(1, Some("modules:r:p")).unwrap();
        assert_eq!(
            registry
                .register(2, Some("modules:r:p"))
                .err()
                .unwrap()
                .to_string(),
            "This operation is already running."
        );
        assert!(registry.register(2, Some("flows:r:p")).is_ok());
        registry.release(1, Some("modules:r:p"));
        assert!(registry.register(3, Some("modules:r:p")).is_ok());
    }

    #[test]
    fn cancel_sets_only_the_flag_of_its_id() {
        let mut registry = Registry::default();
        let first = registry.register(1, None).unwrap();
        let second = registry.register(2, None).unwrap();
        registry.cancel(1);
        registry.cancel(99);
        assert!(first.load(Ordering::SeqCst));
        assert!(!second.load(Ordering::SeqCst));
    }
}
