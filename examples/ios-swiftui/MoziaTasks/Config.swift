import Foundation

/// Where the app's Mozia backend is. All four values are PUBLIC: provisioning writes them to
/// `backend/.generated/public.env`, `scripts/write-config.sh` turns that into
/// `Config/Mozia.local.xcconfig` (git-ignored), and the build puts them in Info.plist. The
/// client key identifies the app and grants nothing on its own; a server key is refused.
struct MoziaEnvironment: Equatable {
    let serverURL: String
    let appKey: String
    let appId: Int
    let tasksCollectionId: Int
    /// Realtime addresses collections by name; provisioning names this one `tasks`.
    let tasksCollectionName: String
    /// Core's public Reverb settings, or nil when realtime (Beta) is not provisioned.
    let reverb: ReverbConfig?

    static let keys = [
        "MOZIA_PUBLIC_SERVER_URL",
        "MOZIA_PUBLIC_APP_ID",
        "MOZIA_PUBLIC_CLIENT_KEY",
        "MOZIA_PUBLIC_TASKS_COLLECTION_ID",
        "MOZIA_PUBLIC_REVERB_KEY",
        "MOZIA_PUBLIC_REVERB_HOST",
        "MOZIA_PUBLIC_REVERB_PORT",
        "MOZIA_PUBLIC_REVERB_SECURE",
    ]

    /// The values this build carries in its Info.plist.
    static func bundledValues(_ bundle: Bundle = .main) -> [String: String] {
        var values: [String: String] = [:]
        for key in keys {
            if let value = bundle.object(forInfoDictionaryKey: key) as? String { values[key] = value }
        }
        return values
    }

    /// Checks `values` and builds the environment. A `release` build must use https.
    static func parse(_ values: [String: String], release: Bool) -> Result<MoziaEnvironment, ConfigurationError> {
        do {
            return .success(try check(values, release: release))
        } catch let error as ConfigurationError {
            return .failure(error)
        } catch {
            return .failure(ConfigurationError(message: error.localizedDescription))
        }
    }

    private static func check(_ values: [String: String], release: Bool) throws -> MoziaEnvironment {
        func need(_ name: String) throws -> String {
            let value = (values[name] ?? "").trimmingCharacters(in: .whitespaces)
            if value.isEmpty {
                throw ConfigurationError(message: "Missing \(name). Run the backend provisioning, then scripts/write-config.sh (see README).")
            }
            return value
        }
        func id(_ name: String) throws -> Int {
            let value = try need(name)
            guard !value.hasPrefix("+"), let number = Int(value), number > 0 else {
                throw ConfigurationError(message: "\(name) must be a positive number, got \"\(value)\".")
            }
            return number
        }

        let appKey = try need("MOZIA_PUBLIC_CLIENT_KEY")
        guard appKey.range(of: #"^mz_(client|javascript)_\w+$"#, options: .regularExpression) != nil else {
            throw ConfigurationError(message: "MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.")
        }
        let serverURL = try need("MOZIA_PUBLIC_SERVER_URL")
        guard serverURL.hasPrefix("https://") || serverURL.hasPrefix("http://") else {
            throw ConfigurationError(message: "The server URL must start with https:// or http://, got \"\(serverURL)\".")
        }
        if release && !serverURL.hasPrefix("https://") {
            throw ConfigurationError(message: "Release builds need an https:// server URL; \(serverURL) is only allowed in debug builds.")
        }
        return MoziaEnvironment(
            serverURL: serverURL,
            appKey: appKey,
            appId: try id("MOZIA_PUBLIC_APP_ID"),
            tasksCollectionId: try id("MOZIA_PUBLIC_TASKS_COLLECTION_ID"),
            tasksCollectionName: "tasks",
            reverb: try reverb(values)
        )
    }

    /// Realtime (Beta) is on only when provisioning wrote Core's public Reverb settings. The
    /// key, host and port are needed together; a partial set is a configuration error. The
    /// simulator shares this Mac's network, so a loopback host needs no rewrite.
    private static func reverb(_ values: [String: String]) throws -> ReverbConfig? {
        func trimmed(_ name: String) -> String { (values[name] ?? "").trimmingCharacters(in: .whitespaces) }
        let key = trimmed("MOZIA_PUBLIC_REVERB_KEY")
        let host = trimmed("MOZIA_PUBLIC_REVERB_HOST")
        let port = trimmed("MOZIA_PUBLIC_REVERB_PORT")
        if key.isEmpty && host.isEmpty && port.isEmpty { return nil } // realtime not provisioned
        guard !key.isEmpty, !host.isEmpty, !port.hasPrefix("+"), let portNumber = Int(port), portNumber > 0 else {
            throw ConfigurationError(message: "Realtime needs MOZIA_PUBLIC_REVERB_KEY, _HOST and a numeric _PORT together, or none of them.")
        }
        return ReverbConfig(key: key, host: host, port: portNumber, secure: trimmed("MOZIA_PUBLIC_REVERB_SECURE") == "true")
    }
}

/// The PUBLIC Reverb connection values (the app key is public, like a Pusher key).
struct ReverbConfig: Equatable {
    let key: String
    let host: String
    let port: Int
    let secure: Bool
}

/// The build's configuration is missing or unsafe. The app shows `message` instead of starting.
struct ConfigurationError: Error, Equatable {
    let message: String
}
