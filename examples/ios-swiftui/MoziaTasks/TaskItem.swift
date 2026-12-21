import Foundation
import Mozia

/// One task as the app shows it. (Not `Task`, which is Swift concurrency's.)
struct TaskItem: Identifiable, Equatable {
    let id: Int
    var title: String
    var done: Bool

    /// A task read from Core. Fields the caller cannot see are shown as empty.
    init(record: MoziaRecord) {
        id = record.id
        title = record.data["title"]?.jsonValue.stringValue ?? ""
        done = record.data["done"]?.jsonValue.boolValue ?? false
    }

    /// The task after a write that sent `sent`.
    ///
    /// Core 1.1.2 may answer a write with a receipt (no `data`) when the caller may not read
    /// the written record; the Mozia Swift package 1.0.0 decodes it with an empty `data`. A
    /// field missing from the answer therefore keeps the value the app sent. (A non-empty
    /// list-shaped `data` also decodes as empty in 1.0.0, and that cannot be recovered here.)
    // TODO(Mozia iOS 1.1.0): check the SDK's `record.readable` instead of inferring a receipt
    // from missing fields; 1.1.0 also decodes a list `data` as an index-keyed dictionary.
    init(written record: MoziaRecord, sent: TaskItem) {
        id = record.id
        title = record.data["title"]?.jsonValue.stringValue ?? sent.title
        done = record.data["done"]?.jsonValue.boolValue ?? sent.done
    }

    init(id: Int, title: String, done: Bool) {
        self.id = id
        self.title = title
        self.done = done
    }
}
