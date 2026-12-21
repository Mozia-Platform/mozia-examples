import SwiftUI

@main
struct MoziaTasksApp: App {
    /// The model for a configured build, or why the build is not configured.
    @State private var setup: Result<TasksModel, ConfigurationError>

    init() {
        #if DEBUG
        let release = false
        #else
        let release = true
        #endif
        _setup = State(initialValue: MoziaEnvironment.parse(MoziaEnvironment.bundledValues(), release: release)
            .map { TasksModel(env: $0, tokens: KeychainTokenStore()) })
    }

    var body: some Scene {
        WindowGroup {
            switch setup {
            case .success(let model):
                ContentView(model: model)
            case .failure(let problem):
                ConfigurationErrorView(message: problem.message)
            }
        }
    }
}
