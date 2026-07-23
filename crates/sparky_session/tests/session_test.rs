use sparky_ai::Message;
use sparky_session::SessionManager;
use tempfile::tempdir;

#[tokio::test]
async fn test_session_manager_flow() {
    let dir = tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();

    let mut session = SessionManager::create_new(cwd, None).await.unwrap();
    assert!(!session.session_id().is_empty());

    let id1 = session
        .append_message(Message::user("Hello Sparky"))
        .await
        .unwrap();
    let id2 = session
        .append_message(Message::assistant("Hello! How can I help you?", None))
        .await
        .unwrap();

    assert_ne!(id1, id2);
    assert_eq!(id1.len(), 36);
    assert_eq!(id2.len(), 36);
    assert_eq!(uuid::Uuid::parse_str(&id1).unwrap().to_string(), id1);
    assert_eq!(uuid::Uuid::parse_str(&id2).unwrap().to_string(), id2);

    let messages = session.build_context_messages();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0].text(), "Hello Sparky");
    assert_eq!(messages[1].text(), "Hello! How can I help you?");
}

#[tokio::test]
async fn resumes_the_exact_session_with_its_message_history() {
    let dir = tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();
    let session_id = {
        let mut session = SessionManager::create_new(cwd, None).await.unwrap();
        session
            .append_message(Message::user("Build a blue dashboard"))
            .await
            .unwrap();
        session
            .append_message(Message::assistant("I built the dashboard.", None))
            .await
            .unwrap();
        session.session_id().to_string()
    };

    let mut resumed = SessionManager::load(cwd, &session_id).await.unwrap();
    let before_follow_up = resumed.build_context_messages();
    assert_eq!(before_follow_up.len(), 2);
    assert_eq!(before_follow_up[0].text(), "Build a blue dashboard");
    assert_eq!(before_follow_up[1].text(), "I built the dashboard.");

    resumed
        .append_message(Message::user("Make that dashboard green"))
        .await
        .unwrap();
    let after_follow_up = resumed.build_context_messages();
    assert_eq!(after_follow_up.len(), 3);
    assert_eq!(after_follow_up[2].text(), "Make that dashboard green");
}

#[tokio::test]
async fn rejects_non_uuid_session_paths() {
    let dir = tempdir().unwrap();
    let cwd = dir.path().to_str().unwrap();

    let error = SessionManager::load(cwd, "..\\outside")
        .await
        .err()
        .expect("path-like session ids must be rejected");
    assert!(error.to_string().contains("Invalid Sparky session id"));
}
