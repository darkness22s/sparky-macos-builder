use crate::tool::{Tool, ToolExecutionMode, ToolExecutionResult};
use async_trait::async_trait;
use serde_json::json;
use std::path::Path;
use tokio::fs;

pub struct ReadTool;

#[async_trait]
impl Tool for ReadTool {
    fn name(&self) -> &str {
        "read"
    }

    fn label(&self) -> &str {
        "Read File"
    }

    fn description(&self) -> &str {
        "Read file content with line numbers, range selection, and truncation."
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "path": {
                    "type": "string",
                    "description": "Path to file to read"
                },
                "start_line": {
                    "type": "integer",
                    "description": "Optional 1-based start line (inclusive)"
                },
                "end_line": {
                    "type": "integer",
                    "description": "Optional 1-based end line (inclusive)"
                }
            },
            "required": ["path"]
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
        let rel_path = match args.get("path").and_then(|v| v.as_str()) {
            Some(p) => p,
            None => return Ok(ToolExecutionResult::error("Missing 'path' parameter")),
        };

        let full_path = Path::new(cwd).join(rel_path);
        if !full_path.exists() {
            return Ok(ToolExecutionResult::error(format!(
                "File not found: {}",
                rel_path
            )));
        }

        let content = match fs::read_to_string(&full_path).await {
            Ok(c) => c,
            Err(e) => {
                return Ok(ToolExecutionResult::error(format!(
                    "Failed to read file {}: {}",
                    rel_path, e
                )))
            }
        };

        let lines: Vec<&str> = content.lines().collect();
        let total_lines = lines.len();

        let start = args
            .get("start_line")
            .and_then(|v| v.as_u64())
            .map(|v| v as usize)
            .unwrap_or(1);
        let end = args
            .get("end_line")
            .and_then(|v| v.as_u64())
            .map(|v| v as usize)
            .unwrap_or(total_lines);

        let start_idx = if start > 0 { start - 1 } else { 0 };
        let end_idx = usize::min(end, total_lines);

        if start_idx >= total_lines {
            return Ok(ToolExecutionResult::error(format!(
                "start_line ({}) exceeds total lines ({})",
                start, total_lines
            )));
        }

        let mut output = String::new();
        output.push_str(&format!(
            "File: {} (Lines {}-{} of {})\n\n",
            rel_path,
            start_idx + 1,
            end_idx,
            total_lines
        ));

        for i in start_idx..end_idx {
            output.push_str(&format!("{:4}: {}\n", i + 1, lines[i]));
        }

        if output.len() > 100_000 {
            output = format!("{}...\n[Output truncated at 100KB]", &output[..100_000]);
        }

        Ok(ToolExecutionResult::success(output))
    }
}
