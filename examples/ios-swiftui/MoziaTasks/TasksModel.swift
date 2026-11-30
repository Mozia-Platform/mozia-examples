import Foundation
import Mozia
import Observation

enum Phase {
    case restoring, restoreFailed, signedOut, signedIn
}

/// The All/Active/Done view filter, applied over the tasks or the search hits.
enum Filter: String, CaseIterable, Identifiable {
    case all, active, done
    var id: String { rawValue }
    var label: String { rawValue.capitalized }
}

/// All Mozia calls go through the published Mozia Swift package. The signed-in client lives
/// only here and in the TokenStore.
@MainActor
@Observable
final class TasksModel {
    private(set) var phase: Phase = .restoring
    private(set) var email: String?
    private(set) var tasks: [TaskItem] = []
    /// Core's cursor for the next page, or nil on the last one.
    private(set) var nextCursor: String?
    /// The active view filter.
    private(set) var filter: Filter = .all
    /// nil while showing the task list; a list while showing search hits.
    private(set) var searchResults: [TaskItem]?
    private(set) var loadingTasks = false
    private(set) var busy = false
    var error: String?
    private(set) var notice: String?

    /// The rows a screen shows: the search hits or the task list, narrowed by the filter.
    var displayedTasks: [TaskItem] {
        let base = searchResults ?? tasks
        switch filter {
        case .active: return base.filter { !$0.done }
        case .done: return base.filter { $0.done }
        case .all: return base
        }
    }

    @ObservationIgnored private let env: MoziaEnvironment
    @ObservationIgnored private let tokens: TokenStore
    @ObservationIgnored private let anonymous: Mozia
    @ObservationIgnored private var client: Mozia?

    static let pageSize = 50

    init(env: MoziaEnvironment, tokens: TokenStore) {
        self.env = env
        self.tokens = tokens
        // The package has no timeout of its own; a request without an answer after 15 s then
        // fails as NETWORK_ERROR ("The request timed out.").
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 15
        anonymous = Mozia(config: MoziaConfig(
            serverURL: env.serverURL,
            appKey: env.appKey,
            session: URLSession(configuration: configuration)
        ))
    }

    private var appId: AppId { .int(env.appId) }
    private var collectionId: Int { env.tasksCollectionId }

    // MARK: - Session

    /// Checks a stored session with `auth.me`. A revoked or expired one returns to sign-in; an
    /// unreachable server keeps the token so the user can retry.
    func restore() async {
        guard let token = tokens.read() else {
            phase = .signedOut
            return
        }
        phase = .restoring
        error = nil
        let session = anonymous.withSession(token)
        do {
            let me = try await session.auth.me(appId: appId)
            await signedIn(session, email: me.data.user.email)
        } catch {
            if isUnauthenticated(error) {
                signedOut(notice: "Your session has ended. Please log in again.")
            } else {
                phase = .restoreFailed
            }
            self.error = describeError(error)
        }
    }

    func login(email: String, password: String) async {
        await operation {
            let auth = try await self.anonymous.auth.login(
                appId: self.appId,
                params: LoginParams(email: email.trimmingCharacters(in: .whitespaces), password: password)
            )
            await self.sessionCreated(auth)
        }
    }

    func signUp(name: String, email: String, password: String, confirmation: String) async {
        let trimmedEmail = email.trimmingCharacters(in: .whitespaces)
        let trimmedName = name.trimmingCharacters(in: .whitespaces)
        await operation {
            let auth = try await self.anonymous.auth.signup(
                appId: self.appId,
                params: SignupParams(
                    name: trimmedName.isEmpty ? trimmedEmail : trimmedName,
                    email: trimmedEmail,
                    password: password,
                    passwordConfirmation: confirmation
                )
            )
            await self.sessionCreated(auth)
        }
    }

    /// Revokes the session on the server, then always forgets it locally.
    func logout() async {
        guard let current = client, !busy else { return }
        busy = true
        error = nil
        var revoked = false
        do {
            _ = try await current.auth.logout(appId: appId)
            revoked = true
        } catch {
            revoked = false
        }
        signedOut(notice: revoked
            ? "You are logged out."
            : "Logged out on this device; the server could not revoke the session.")
        busy = false
    }

    /// Forgets a stored session that could not be checked, to sign in with another account.
    func forgetSession() {
        signedOut(notice: nil)
    }

    private func sessionCreated(_ auth: AuthResponse) async {
        let token = auth.data.sessionToken
        let stored = tokens.save(token)
        await signedIn(anonymous.withSession(token), email: auth.data.user.email)
        if !stored {
            notice = "This device could not store the session, so you will need to log in again next time."
        }
    }

    private func signedIn(_ session: Mozia, email: String?) async {
        client = session
        phase = .signedIn
        self.email = email
        tasks = []
        nextCursor = nil
        filter = .all
        searchResults = nil
        error = nil
        notice = nil
        do {
            try await loadFirstPage()
        } catch {
            report(error)
        }
    }

    private func signedOut(notice: String?) {
        tokens.clear()
        client = nil
        phase = .signedOut
        email = nil
        tasks = []
        nextCursor = nil
        filter = .all
        searchResults = nil
        loadingTasks = false
        error = nil
        self.notice = notice
    }

    // MARK: - Tasks

    func refresh() async {
        await operation { try await self.loadFirstPage() }
    }

    /// Appends the next page, following Core's cursor (newest first).
    func loadMore() async {
        await operation {
            guard let cursor = self.nextCursor else { return }
            let page = try await self.signedInClient().records.query(
                appId: self.appId,
                collectionId: self.collectionId,
                params: QueryParams(limit: Self.pageSize, cursor: cursor)
            )
            let known = Set(self.tasks.map(\.id))
            self.tasks += page.data.map(TaskItem.init(record:)).filter { !known.contains($0.id) }
            self.nextCursor = page.meta?.nextCursor
        }
    }

    /// Returns true when the task was stored.
    @discardableResult
    func add(_ rawTitle: String) async -> Bool {
        guard let title = validTitle(rawTitle) else { return invalid("A task needs a title.") }
        return await operation {
            let made = try await self.signedInClient().records.create(
                appId: self.appId,
                collectionId: self.collectionId,
                data: ["title": title, "done": false]
            )
            let task = TaskItem(written: made.data, sent: TaskItem(id: made.data.id, title: title, done: false))
            self.tasks = [task] + self.tasks.filter { $0.id != task.id }
        }
    }

    func setDone(_ task: TaskItem, _ done: Bool) async {
        var sent = task
        sent.done = done
        await update(task, changes: ["done": done], sent: sent)
    }

    func rename(_ task: TaskItem, to rawTitle: String) async {
        guard let title = validTitle(rawTitle) else {
            _ = invalid("A task needs a title.")
            return
        }
        var sent = task
        sent.title = title
        await update(task, changes: ["title": title], sent: sent)
    }

    /// A task that is already gone (404) is removed too, with a notice.
    func delete(_ task: TaskItem) async {
        var gone = false
        let ok = await operation {
            do {
                try await self.signedInClient().records.delete(
                    appId: self.appId, collectionId: self.collectionId, recordId: task.id
                )
            } catch {
                guard isNotFound(error) else { throw error }
                gone = true
            }
            self.tasks.removeAll { $0.id == task.id }
        }
        if ok && gone { notice = "That task was already gone from Mozia." }
    }

    private func update(_ task: TaskItem, changes: [String: Any], sent: TaskItem) async {
        await operation {
            let saved = try await self.signedInClient().records.patch(
                appId: self.appId, collectionId: self.collectionId, recordId: task.id, data: changes
            )
            let next = TaskItem(written: saved.data, sent: sent)
            self.tasks = self.tasks.map { $0.id == next.id ? next : $0 }
        }
    }

    private func loadFirstPage() async throws {
        loadingTasks = true
        defer { loadingTasks = false }
        // Newest first is Core's default order; the first page already carries a cursor.
        let page = try await signedInClient().records.query(
            appId: appId,
            collectionId: collectionId,
            params: QueryParams(limit: Self.pageSize)
        )
        tasks = page.data.map(TaskItem.init(record:))
        nextCursor = page.meta?.nextCursor
    }

    // MARK: - Search & filter

    /// Searches the caller's readable records with Core's `GET /search` (a Beta substring
    /// match). An empty query clears the search and returns to the task list.
    func search(_ rawQuery: String) async {
        let q = rawQuery.trimmingCharacters(in: .whitespaces)
        if q.isEmpty {
            clearSearch()
            return
        }
        await operation {
            let page = try await self.signedInClient().records.search(
                appId: self.appId, q: q, limit: Self.pageSize, collectionId: self.collectionId
            )
            self.searchResults = page.data.map(TaskItem.init(record:))
        }
    }

    func clearSearch() {
        guard searchResults != nil else { return }
        searchResults = nil
    }

    func setFilter(_ next: Filter) {
        guard filter != next else { return }
        filter = next
    }

    // MARK: - Plumbing

    /// Runs one request while the UI is busy. Errors become a message and a 401 ends the
    /// session. Returns true when `block` finished without an error.
    @discardableResult
    private func operation(_ block: () async throws -> Void) async -> Bool {
        if busy { return false }
        busy = true
        error = nil
        notice = nil
        defer { busy = false }
        do {
            try await block()
            return true
        } catch {
            report(error)
            return false
        }
    }

    private func report(_ error: Error) {
        if client != nil && isUnauthenticated(error) {
            signedOut(notice: "Your session has ended. Please log in again.")
        }
        self.error = describeError(error)
    }

    private func invalid(_ message: String) -> Bool {
        error = message
        notice = nil
        return false
    }

    private func signedInClient() throws -> Mozia {
        guard let client else { throw MoziaError(message: "Not signed in.", status: 0, code: "UNAUTHENTICATED") }
        return client
    }
}
