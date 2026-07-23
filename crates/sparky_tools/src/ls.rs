use crate::tool::{Tool, ToolExecutionMode, ToolExecutionResult};
use async_trait::async_trait;
use serde_json::json;
use std::path::Path;
use walkdir::WalkDir;

pub struct LsTool;

#[async_trait]
impl Tool for LsTool {
    fn name(&self) -> &str {
        "ls"
    }

    fn label(&self) -> &str {
        "List Directory"
    }

    fn description(&self) -> &str {
        "List files and directories in a given path."
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Directory path to list (default: current working directory)"
                },
                "recursive": {
                    "type": "boolean",
                    "description": "Whether to list recursively (default: false)"
                }
            }
        })
    }

    fn execution_mode(&self) -> ToolExecutionMode {
        ToolExecutionMode::Parallel
    }

    async fn execute(
        &self,
        args: serde_json::Value,
        cwd: &str,
    ) -> anyhow::Result<ToolExecutionResult> {
        let rel_path = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
        let recursive = args
            .get("recursive")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        let target_dir = Path::new(cwd).join(rel_path);
        if !target_dir.exists() {
            return Ok(ToolExecutionResult::error(format!(
                "Path not found: {}",
                rel_path
            )));
        }

        // Canonicalize so strip_prefix works reliably on all platforms/temp dirs
        let canonical = match target_dir.canonicalize() {
            Ok(p) => p,
            Err(e) => {
                return Ok(ToolExecutionResult::error(format!(
                    "Cannot access path: {}",
                    e
                )))
            }
        };

        let max_depth = if recursive { usize::MAX } else { 1 };
        let mut output = String::new();
        output.push_str(&format!(
            "Listing: {} (recursive: {})\n\n",
            rel_path, recursive
        ));

        let walker = WalkDir::new(&canonical).max_depth(max_depth).into_iter();
        let mut count = 0;

        for entry in walker.filter_map(|e| e.ok()) {
            if entry.path() == canonical {
                continue;
            }
            let name = entry.file_name().to_string_lossy();
            if name.starts_with('.') {
                continue;
            }
            let relative = entry
                .path()
                .strip_prefix(&canonical)
                .unwrap_or(entry.path());
            let file_type = if entry.file_type().is_dir() {
                "DIR "
            } else {
                "FILE"
            };
            let size_str = entry
                .metadata()
                .map(|m| format!("{} B", m.len()))
                .unwrap_or_else(|_| "-".to_string());

            output.push_str(&format!(
                "[{}] {:<40} {}\n",
                file_type,
                relative.display(),
                size_str
            ));
            count += 1;
            if count >= 1000 {
                output.push_str("\n[Listing capped at 1000 entries]");
                break;
            }
        }

        Ok(ToolExecutionResult::success(output))
    }
}
