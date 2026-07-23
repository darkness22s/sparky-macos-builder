use crate::path_guard::canonicalize_existing;
use crate::tool::{truncate_output, Tool, ToolExecutionMode, ToolExecutionResult};
use async_trait::async_trait;
use serde_json::json;
use tokio::fs;

pub struct ReadTool {
    output_limit: usize,
}

impl ReadTool {
    pub fn new(output_limit: usize) -> Self {
        Self { output_limit }
    }
}

impl Default for ReadTool {
    fn default() -> Self {
        Self::new(sparky_config::DEFAULT_TOOL_OUTPUT_LIMIT_BYTES)
    }
}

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

        let full_path = match canonicalize_existing(cwd, rel_path) {
            Ok(path) => path,
            Err(err) => return Ok(ToolExecutionResult::error(err.to_string())),
        };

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

        output = truncate_output(output, self.output_limit);

        Ok(ToolExecutionResult::success(output))
    }
}
