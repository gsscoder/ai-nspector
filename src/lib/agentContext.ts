import { BookOpen, Puzzle, ScrollText, SlidersHorizontal, type LucideIcon } from "lucide-react";
import type { AgentFile, AgentGroup } from "@/types";

// In display order.
export const AGENT_GROUPS: { id: AgentGroup; label: string; Icon: LucideIcon }[] = [
  { id: "instructions", label: "Instructions", Icon: ScrollText },
  { id: "knowledge", label: "Knowledge", Icon: BookOpen },
  { id: "agents", label: "Agents and skills", Icon: Puzzle },
  { id: "config", label: "Tool configuration", Icon: SlidersHorizontal },
];

// Files that an agent does not read as text. SVG is text.
const BINARY_EXTENSIONS = new Set(
  (
    "png jpg jpeg gif webp avif bmp ico tif tiff woff woff2 ttf otf eot zip gz tgz tar bz2 xz 7z rar jar " +
    "pdf docx xlsx pptx mp3 mp4 wav ogg webm mov exe dll so dylib wasm pyc db sqlite"
  ).split(" "),
);

export const isBinary = ({ path }: AgentFile) => BINARY_EXTENSIONS.has(path.split(".").pop()?.toLowerCase() ?? "");

const ENV_FILE = /(^|\/)\.env(\.[^/]*)?$/i;
const realPath = ({ path, linkTarget }: AgentFile) => linkTarget ?? path;

// Tool configuration, and `.env` or `.env.*` in any group; also through a link. `files` are all agent files of the repo.
export const canHoldSecrets = (file: AgentFile, files: AgentFile[]) =>
  ENV_FILE.test(file.path) ||
  ENV_FILE.test(realPath(file)) ||
  files.some((f) => f.group === "config" && realPath(f) === realPath(file));

// An estimate: file size in bytes / 4, without binary files.
export const estimateTokens = (files: AgentFile[]) =>
  files.reduce((sum, f) => sum + (isBinary(f) ? 0 : f.size), 0) / 4;

export const startTokens = (files: AgentFile[]) => estimateTokens(files.filter((f) => f.atStart));
