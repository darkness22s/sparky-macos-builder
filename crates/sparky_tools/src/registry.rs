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
}
