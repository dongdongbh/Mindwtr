public enum NativeLaunchSplash {
    public static let minimum: Duration = .milliseconds(500)

    public static func hold(shownFor: Duration, opensTarget: Bool) -> Duration {
        opensTarget ? .zero : max(.zero, minimum - shownFor)
    }
}
