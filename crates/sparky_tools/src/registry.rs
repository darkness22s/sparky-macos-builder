use crate::bash::BashTool;
use crate::edit::EditTool;
use crate::find::FindTool;
use crate::grep::GrepTool;
use crate::ls::LsTool;
use crate::read::ReadTool;
use crate::tool::Tool;
use crate::web_search::WebSearchTool;
use crate::write::WriteTool;
use sparky_ai::ToolParamSchema;
use sparky_config::ToolOutputLimits;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Default, Clone)]
pub struct ToolRegistry {
    tools: HashMap<String, Arc<dyn Tool>>,
}

impl ToolRegistry {
    pub fn new() -> Self {
        Self::with_output_limits(ToolOutputLimits::default())
    }

    pub fn with_output_limits(limits: ToolOutputLimits) -> Self {
        let mut reg = Self::default();
        reg.register(Arc::new(ReadTool::new(limits.read_bytes)));
        reg.register(Arc::new(WriteTool));
        reg.register(Arc::new(EditTool));
        reg.register(Arc::new(BashTool::new(limits.bash_bytes)));
        reg.register(Arc::new(LsTool));
        reg.register(Arc::new(GrepTool));
        reg.register(Arc::new(WebSearchTool));
        reg.register(Arc::new(FindTool));
        reg
    }

    pub fn register(&mut self, tool: Arc<dyn Tool>) {
        self.tools.insert(tool.name().to_string(), tool);
    }

    pub fn get(&self, name: &str) -> Option<Arc<dyn Tool>> {
        self.tools.get(name).cloned()
    }

    pub fn get_schemas(&self) -> Vec<ToolParamSchema> {
        self.tools
            .values()
            .map(|t| ToolParamSchema {
                name: t.name().to_string(),
                description: t.description().to_string(),
                parameters: t.parameters(),
            })
            .collect()
    }

    pub fn get_plan_schemas(&self) -> Vec<ToolParamSchema> {
        let mut schemas: Vec<_> = self
            .tools
            .values()
            .filter(|tool| is_plan_safe_tool(tool.name(), tool.description()))
            .map(|tool| ToolParamSchema {
                name: tool.name().to_string(),
                description: tool.description().to_string(),
                parameters: tool.parameters(),
            })
            .collect();
        schemas.sort_by(|left, right| left.name.cmp(&right.name));
        schemas
    }
}

/// Decide whether a tool can improve a plan without changing the workspace or
/// executing the requested implementation. This is intentionally shared by
/// schema exposure and execution enforcement so an untrusted model cannot
/// bypass Plan mode by guessing a hidden tool name.
pub fn is_plan_safe_tool(name: &str, description: &str) -> bool {
    let normalized = name.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }

    if matches!(
        normalized.as_str(),
        "read"
            | "ls"
            | "grep"
            | "find"
            | "web_search"
            | "ask"
            | "ask_user"
            | "request_user_input"
            | "plan"
            | "update_plan"
            | "create_plan"
    ) {
        return true;
    }

    if normalized.starts_with("preview_") {
        return matches!(
            normalized.strip_prefix("preview_").unwrap_or_default(),
            "status" | "open" | "navigate" | "snapshot" | "screenshot" | "inspect" | "logs"
        );
    }

    const DENIED_MARKERS: &[&str] = &[
        "write",
        "edit",
        "patch",
        "apply",
        "bash",
        "shell",
        "terminal",
        "exec",
        "run",
        "command",
        "delete",
        "remove",
        "move",
        "rename",
        "copy",
        "install",
        "deploy",
        "commit",
        "push",
        "click",
        "type",
        "upload",
        "send",
    ];
    if DENIED_MARKERS.iter().any(|marker| normalized.contains(marker)) {
        return false;
    }

    const READ_PREFIXES: &[&str] = &[
        "read_",
        "list_",
        "search_",
        "find_",
        "get_",
        "fetch_",
        "query_",
        "inspect_",
        "describe_",
        "view_",
        "status_",
        "tree_",
        "git_status",
        "git_diff",
        "git_log",
        "git_show",
    ];
    const READ_SUFFIXES: &[&str] = &[
        "_read",
        "_list",
        "_search",
        "_find",
        "_get",
        "_fetch",
        "_query",
        "_inspect",
        "_describe",
        "_status",
        "_diff",
        "_show",
    ];
    if READ_PREFIXES.iter().any(|prefix| normalized.starts_with(prefix))
        || READ_SUFFIXES.iter().any(|suffix| normalized.ends_with(suffix))
    {
        return true;
    }

    let normalized_description = description.trim().to_ascii_lowercase();
    normalized_description.contains("read-only") || normalized_description.contains("read only")
}

#[cfg(test)]
mod tests {
    use super::is_plan_safe_tool;

    #[test]
    fn exposes_context_tools_but_rejects_mutating_tools_in_plan_mode() {
        assert!(is_plan_safe_tool("read", "Read a file"));
        assert!(is_plan_safe_tool("github_search", "Search repository metadata"));
        assert!(is_plan_safe_tool("preview_snapshot", "Inspect the shared preview"));
        assert!(is_plan_safe_tool("ask", "Ask the user a multiple-choice question"));
        assert!(is_plan_safe_tool("update_plan", "Update the current plan"));
        assert!(!is_plan_safe_tool("write", "Write a file"));
        assert!(!is_plan_safe_tool("bash", "Run a shell command"));
        assert!(!is_plan_safe_tool("preview_click", "Click an element"));
        assert!(!is_plan_safe_tool("github_create_issue", "Create an issue"));
    }
}
