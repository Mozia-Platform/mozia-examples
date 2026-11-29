import Foundation
import Security

/// Keeps the app user's session token between launches.
protocol TokenStore {
    /// The stored token, or nil when there is none or it cannot be read.
    func read() -> String?
    /// Stores the token. Returns false when the device could not store it.
    @discardableResult func save(_ token: String) -> Bool
    /// Forgets the token.
    func clear()
}

/// The token in the iOS Keychain, readable only while the device is unlocked and never
/// migrated to another device. The raw token is never written elsewhere or logged.
struct KeychainTokenStore: TokenStore {
    private let service = "io.mozia.examples.tasks.session"
    private let account = "session"

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    func read() -> String? {
        var search = query
        search[kSecReturnData as String] = true
        search[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let token = String(data: data, encoding: .utf8),
              !token.isEmpty
        else { return nil }
        return token
    }

    @discardableResult
    func save(_ token: String) -> Bool {
        clear()
        var item = query
        item[kSecValueData as String] = Data(token.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    func clear() {
        _ = SecItemDelete(query as CFDictionary)
    }
}
