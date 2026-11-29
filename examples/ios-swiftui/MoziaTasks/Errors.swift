import Foundation
import Mozia

/// A short, readable description of any error a Mozia call can end with. The Mozia Swift
/// package derives a code from the HTTP status when Core sends none, and reports a failed or
/// timed-out connection as NETWORK_ERROR.
func describeError(_ error: Error) -> String {
    if let error = error as? MoziaError {
        let fields = (error.errors ?? [:]).keys.sorted().flatMap { error.errors?[$0] ?? [] }.joined(separator: " ")
        let status = error.status > 0 ? " (\(error.status))" : ""
        // RATE_LIMIT (429) carries Retry-After; the SDK never retries on its own.
        let wait = error.retryAfter.map { " Try again in \($0) s." } ?? ""
        return "\(error.code ?? "ERROR")\(status): \(fields.isEmpty ? error.message : fields)\(wait)"
    }
    return "UNEXPECTED: \(error.localizedDescription)"
}

func isUnauthenticated(_ error: Error) -> Bool {
    guard let error = error as? MoziaError else { return false }
    return error.status == 401 || error.code == "UNAUTHENTICATED"
}

func isNotFound(_ error: Error) -> Bool {
    guard let error = error as? MoziaError else { return false }
    return error.status == 404 || error.code == "NOT_FOUND"
}

/// The title to store, or nil when there is none. Mozia Core rejects a MISSING required field
/// with 422 but stores an empty string as null, so the app checks the title itself.
func validTitle(_ raw: String) -> String? {
    let title = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return title.isEmpty ? nil : title
}
