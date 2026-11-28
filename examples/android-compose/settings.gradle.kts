pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    // Google's repository and Maven Central only: the Mozia SDK comes from its published
    // release on Maven Central, never from a local build.
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "mozia-tasks-android"
include(":app")
