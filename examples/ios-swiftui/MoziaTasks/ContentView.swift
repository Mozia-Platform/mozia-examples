import SwiftUI

struct ConfigurationErrorView: View {
    let message: String

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("This build is not configured").font(.title2.weight(.semibold))
            Text(message).accessibilityIdentifier("configuration-error")
            Spacer()
        }
        .padding(24)
    }
}

struct ContentView: View {
    @Bindable var model: TasksModel

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if model.busy || model.loadingTasks {
                    ProgressView().progressViewStyle(.linear).accessibilityIdentifier("busy")
                }
                if let error = model.error {
                    Banner(text: error, isError: true) { model.error = nil }
                        .accessibilityIdentifier("error")
                }
                if let notice = model.notice {
                    Banner(text: notice, isError: false, onDismiss: nil).accessibilityIdentifier("notice")
                }
                switch model.phase {
                case .restoring:
                    Spacer()
                    ProgressView("Checking your session…")
                    Spacer()
                case .restoreFailed:
                    RestoreFailedView(model: model)
                case .signedOut:
                    SignInView(model: model)
                case .signedIn:
                    TaskListView(model: model)
                }
            }
            .navigationTitle("Mozia Tasks")
            .toolbar {
                if model.phase == .signedIn {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button("Refresh") { Task { await model.refresh() } }
                            .disabled(model.busy)
                        Button("Log out") { Task { await model.logout() } }
                            .disabled(model.busy)
                    }
                }
            }
        }
        .task { await model.restore() }
    }
}

private struct Banner: View {
    let text: String
    let isError: Bool
    let onDismiss: (() -> Void)?

    var body: some View {
        HStack(alignment: .top) {
            Text(text).frame(maxWidth: .infinity, alignment: .leading)
            if let onDismiss {
                Button("Dismiss", action: onDismiss).font(.footnote)
            }
        }
        .padding(12)
        .foregroundStyle(isError ? Color.red : Color.primary)
        .background(isError ? Color.red.opacity(0.1) : Color.green.opacity(0.1))
        .accessibilityElement(children: .combine)
    }
}

private struct RestoreFailedView: View {
    let model: TasksModel

    var body: some View {
        VStack(spacing: 12) {
            Text("Your session could not be checked. Mozia may be unreachable.")
                .multilineTextAlignment(.center)
            Button("Try again") { Task { await model.restore() } }
                .buttonStyle(.borderedProminent)
            Button("Use another account") { model.forgetSession() }
            Spacer()
        }
        .padding(24)
    }
}

private struct SignInView: View {
    let model: TasksModel
    @State private var signUp = false
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var confirmation = ""

    var body: some View {
        Form {
            Picker("Mode", selection: $signUp) {
                Text("Log in").tag(false)
                Text("Sign up").tag(true)
            }
            .pickerStyle(.segmented)

            if signUp {
                TextField("Name", text: $name).textContentType(.name)
            }
            TextField("Email", text: $email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            SecureField("Password", text: $password)
                .textContentType(signUp ? .newPassword : .password)
            if signUp {
                SecureField("Confirm password", text: $confirmation).textContentType(.newPassword)
            }
            Button(signUp ? "Sign up" : "Log in") {
                Task {
                    if signUp {
                        await model.signUp(name: name, email: email, password: password, confirmation: confirmation)
                    } else {
                        await model.login(email: email, password: password)
                    }
                }
            }
            .disabled(model.busy)
        }
    }
}

private struct TaskListView: View {
    let model: TasksModel
    @State private var newTitle = ""
    @State private var query = ""
    @State private var renaming: TaskItem?
    @State private var renameTitle = ""

    private var summary: String {
        if let results = model.searchResults {
            if results.isEmpty { return "No tasks match your search." }
            let count = model.displayedTasks.count
            let note = model.filter == .all ? "" : " (\(model.filter.rawValue))"
            return "\(count) search result\(count == 1 ? "" : "s")\(note)"
        }
        if model.tasks.isEmpty {
            return model.loadingTasks ? "Loading tasks…" : "No tasks yet. Add your first one above."
        }
        let done = model.tasks.filter(\.done).count
        let note = model.filter == .all ? "" : ", showing \(model.filter.rawValue)"
        return "\(done) of \(model.tasks.count)\(model.nextCursor == nil ? "" : "+") done\(note)"
    }

    var body: some View {
        List {
            Section {
                if let email = model.email {
                    Text("Signed in as \(email)").font(.footnote).foregroundStyle(.secondary)
                }
                if let live = model.live {
                    Text(live).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("live")
                }
                HStack {
                    TextField("New task", text: $newTitle)
                        .onSubmit(add)
                    Button("Add", action: add).disabled(model.busy)
                }
                HStack {
                    TextField("Search", text: $query)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit(runSearch)
                        .accessibilityIdentifier("search")
                    Button("Search", action: runSearch).disabled(model.busy)
                    if model.searchResults != nil {
                        Button("Clear", action: clearSearch).disabled(model.busy)
                    }
                }
                Picker("Filter", selection: Binding(
                    get: { model.filter },
                    set: { model.setFilter($0) }
                )) {
                    ForEach(Filter.allCases) { filter in Text(filter.label).tag(filter) }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("filter")
                Text(summary).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("summary")
            }
            Section {
                ForEach(model.displayedTasks) { task in
                    HStack {
                        Toggle(isOn: Binding(
                            get: { task.done },
                            set: { done in Task { await model.setDone(task, done) } }
                        )) {
                            Text(task.title)
                                .strikethrough(task.done)
                                .foregroundStyle(task.done ? .secondary : .primary)
                        }
                        .toggleStyle(.switch)
                        .disabled(model.busy)
                        .accessibilityLabel("Done: \(task.title)")
                    }
                    .swipeActions {
                        Button("Delete", role: .destructive) { Task { await model.delete(task) } }
                        Button("Rename") {
                            renameTitle = task.title
                            renaming = task
                        }
                    }
                }
                if model.searchResults == nil && model.nextCursor != nil {
                    Button("Load more") { Task { await model.loadMore() } }
                        .disabled(model.busy)
                        .accessibilityIdentifier("load-more")
                }
            }
        }
        .alert("Rename task", isPresented: Binding(
            get: { renaming != nil },
            set: { if !$0 { renaming = nil } }
        )) {
            TextField("Title", text: $renameTitle)
            Button("Save") {
                if let task = renaming { Task { await model.rename(task, to: renameTitle) } }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        }
    }

    private func add() {
        let title = newTitle
        Task {
            if await model.add(title) { newTitle = "" }
        }
    }

    private func runSearch() {
        let q = query
        Task { await model.search(q) }
    }

    private func clearSearch() {
        query = ""
        model.clearSearch()
    }
}
