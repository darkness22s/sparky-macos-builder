use sparky_tools::{EditTool, FindTool, GrepTool, LsTool, ReadTool, Tool, WriteTool};
use tempfile::tempdir;

#[tokio::test]
async fn test_write_read_edit_tools() {
    let dir = tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();

    let write_tool = WriteTool;
    let read_tool = ReadTool;
    let edit_tool = EditTool;

    // Test Write
    let write_res = write_tool
        .execute(
            serde_json::json!({
                "path": "test.txt",
                "content": "Hello World\nLine 2\nLine 3"
            }),
            cwd,
        )
        .await
        .unwrap();

    assert!(!write_res.is_error);

    // Test Read
    let read_res = read_tool
        .execute(
            serde_json::json!({
                "path": "test.txt",
                "start_line": 1,
                "end_line": 2
            }),
            cwd,
        )
        .await
        .unwrap();

    assert!(!read_res.is_error);
    assert!(read_res.output.contains("Hello World"));

    // Test Edit
    let edit_res = edit_tool
        .execute(
            serde_json::json!({
                "path": "test.txt",
                "old_text": "Hello World",
                "new_text": "Hello Sparky"
            }),
            cwd,
        )
        .await
        .unwrap();

    assert!(!edit_res.is_error);

    // Verify Read after edit
    let read_after = read_tool
        .execute(serde_json::json!({ "path": "test.txt" }), cwd)
        .await
        .unwrap();

    assert!(read_after.output.contains("Hello Sparky"));
}

#[tokio::test]
async fn test_ls_grep_find_tools() {
    let dir = tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();

    let write_tool = WriteTool;
    write_tool
        .execute(
            serde_json::json!({
                "path": "src/main.rs",
                "content": "fn main() {\n    println!(\"Sparky AI\");\n}"
            }),
            cwd,
        )
        .await
        .unwrap();

    let ls_tool = LsTool;
    let ls_res = ls_tool
        .execute(serde_json::json!({ "path": ".", "recursive": false }), cwd)
        .await
        .unwrap();

    assert!(!ls_res.is_error);
    assert!(ls_res.output.contains("src"));

    let grep_tool = GrepTool;
    let grep_res = grep_tool
        .execute(serde_json::json!({ "pattern": "Sparky AI" }), cwd)
        .await
        .unwrap();

    assert!(!grep_res.is_error);
    assert!(grep_res.output.contains("main.rs"));

    let find_tool = FindTool;
    let find_res = find_tool
        .execute(serde_json::json!({ "pattern": "*.rs" }), cwd)
        .await
        .unwrap();

    assert!(!find_res.is_error);
    assert!(find_res.output.contains("main.rs"));
}
