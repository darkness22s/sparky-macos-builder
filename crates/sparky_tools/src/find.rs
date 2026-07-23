use crate::tool::{Tool, ToolExecutionMode, ToolExecutionResult};
use async_trait::async_trait;
use glob::Pattern;
use serde_json::json;
use std::path::Path;
use walkdir::WalkDir;

pub struct FindTool;

#[async_trait]
impl Tool for FindTool {
    fn name(&self) -> &str {
        "find"
    }

    fn label(&self) -> &str {
        "Find Files"
    }

    fn description(&self) -> &str {
        "Find files matching a glob pattern."
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "pattern": {
                    "type": "string",
                    "description": "Glob pattern (e.g. '*.rs', 'src/**/*.ts')"
                },
                "path": {
                    "type": "string",
                    "description": "Directory to search in (default: .)"
                }
            },
            "required": ["pattern"]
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
        let pattern_str = match args.get("pattern").and_then(|v| v.as_str()) {
            Some(p) => p,
            None => return Ok(ToolExecutionResult::error("Missing 'pattern' parameter")),
        };

        let rel_path = args.get("path").and_then(|v| v.as_str()).unwrap_or(".");
        let root = Path::new(cwd).join(rel_path);

        if !root.exists() {
            return Ok(ToolExecutionResult::error(format!(
                "Path not found: {}",
                rel_path
            )));
        }

        let pattern = match Pattern::new(pattern_str) {
            Ok(p) => p,
            Err(e) => {
                return Ok(ToolExecutionResult::error(format!(
                    "Invalid glob pattern: {}",
                    e
                )))
            }
        };

        let mut output = String::new();
        let mut count = 0;

        for entry in WalkDir::new(&root).into_iter().filter_map(|e| e.ok()) {
            let rel = entry.path().strip_prefix(cwd).unwrap_or(entry.path());
            let file_name = entry.file_name().to_string_lossy();

            if pattern.matches(&file_name) || pattern.matches_path(rel) {
                output.push_str(&format!("{}\n", rel.display()));
                count += 1;
                if count >= 1000 {
                    output.push_str("\n[Find capped at 1000 matches]");
                    break;
                }
            }
        }

        if output.is_empty() {
            Ok(ToolExecutionResult::success("No matching files found."))
        } else {
            Ok(ToolExecutionResult::success(output))
        }
    }
}
