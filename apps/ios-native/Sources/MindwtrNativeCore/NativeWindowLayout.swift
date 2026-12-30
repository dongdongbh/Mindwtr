import CoreGraphics

public enum NativeBarEdge: Equatable, Sendable { case leading, trailing }
public enum NativeNavigationStyle: Equatable, Sendable { case bottomBar, rail(NativeBarEdge), sidebar }
public enum NativeScreenKind: Equatable, Sendable { case list, wide, guided }

public struct NativeWindow: Equatable, Sendable {
    public var size: CGSize
    public var top: CGFloat
    public var leading: CGFloat
    public var bottom: CGFloat
    public var trailing: CGFloat
    public var textScale: CGFloat
    public var verticalBarEdge: NativeBarEdge?
    public var phone: Bool
    public var sidebarHidden: Bool
    public var bentFold: CGRect?

    public init(size: CGSize, top: CGFloat = 0, leading: CGFloat = 0, bottom: CGFloat = 0, trailing: CGFloat = 0,
                textScale: CGFloat = 1, verticalBarEdge: NativeBarEdge? = nil, phone: Bool = false,
                sidebarHidden: Bool = false, bentFold: CGRect? = nil) {
        self.size = size
        self.top = top
        self.leading = leading
        self.bottom = bottom
        self.trailing = trailing
        self.textScale = textScale
        self.verticalBarEdge = verticalBarEdge
        self.phone = phone
        self.sidebarHidden = sidebarHidden
        self.bentFold = bentFold
    }
}

extension NativeWindow {
    public static let phone = NativeWindow(size: CGSize(width: 390, height: 844), phone: true)
}

public enum NativeKeyboard {
    static let narrowestDockedWidth: CGFloat = 375

    public static func floats(_ frame: CGRect, screenWidth: CGFloat) -> Bool {
        !frame.isEmpty && frame.width < min(narrowestDockedWidth, screenWidth)
    }
}

public struct NativePanes: Equatable, Sendable {
    public var primary: CGRect
    public var detail: CGRect?

    public init(primary: CGRect, detail: CGRect? = nil) {
        self.primary = primary
        self.detail = detail
    }
}

public struct NativeWindowLayout: Equatable, Sendable {
    public static let bottomBarHeight: CGFloat = 54
    public static let railWidth: CGFloat = 80
    public static let sidebarWidth: CGFloat = 240
    public static let splitContentWidth: CGFloat = 640
    public static let wideDetailWidth: CGFloat = 400
    public static let wideContentWidth: CGFloat = 480
    public static let dialogWidth: CGFloat = 560
    public static let guidedWidth: CGFloat = 640
    public static let readingWidth: CGFloat = 600
    public static let buttonWidth: CGFloat = 480
    public static let usableHalfHeight: CGFloat = 260

    public let navigation: NativeNavigationStyle
    public let navigationWidth: CGFloat
    public let content: CGRect
    public let compact: Bool
    public let splits: Bool
    public let opensTaskInSheet: Bool
    public let sidebarFits: Bool
    private let window: NativeWindow
    private let largerHalf: CGRect?

    public init(_ window: NativeWindow) {
        self.window = window
        let usableHeight = window.size.height - window.top - window.bottom
        let compact = window.size.width < 600 || usableHeight < 480
        self.compact = compact
        let splitWidth = Self.splitContentWidth * min(max(window.textScale, 1), 1.35)
        let insetWidth = window.size.width - window.leading - window.trailing
        let sidebarFits = !compact && window.verticalBarEdge == nil && !window.phone
            && window.size.width >= 1_100 && insetWidth - Self.sidebarWidth >= splitWidth
        self.sidebarFits = sidebarFits
        opensTaskInSheet = window.phone && window.verticalBarEdge == nil && compact

        var leading = window.leading, trailing = window.trailing
        if let edge = window.verticalBarEdge {
            navigation = .rail(edge)
            navigationWidth = max(Self.railWidth, edge == .leading ? leading : trailing)
            if edge == .leading { leading = navigationWidth } else { trailing = navigationWidth }
        } else if compact || window.phone {
            navigation = .bottomBar
            navigationWidth = 0
        } else if sidebarFits && !window.sidebarHidden {
            navigation = .sidebar
            navigationWidth = leading + Self.sidebarWidth
            leading = navigationWidth
        } else {
            navigation = .rail(.leading)
            navigationWidth = leading + Self.railWidth
            leading = navigationWidth
        }
        var area = CGRect(x: leading, y: 0, width: max(0, window.size.width - leading - trailing), height: window.size.height)
        var splits = !compact && area.width >= splitWidth
        if let fold = window.bentFold, fold.width >= fold.height {
            splits = false
            let bar = navigation == .bottomBar ? Self.bottomBarHeight : 0
            let above = fold.minY - window.top, below = window.size.height - window.bottom - bar - fold.maxY
            let half = above >= below ? CGRect(x: 0, y: 0, width: window.size.width, height: fold.minY)
                : CGRect(x: 0, y: fold.maxY, width: window.size.width, height: window.size.height - fold.maxY)
            if window.size.width >= 600 || min(above, below) < Self.usableHalfHeight {
                area.origin.y = half.minY
                area.size.height = half.height
            }
            largerHalf = half
        } else {
            largerHalf = nil
        }
        content = area
        self.splits = splits
    }

    private var verticalFold: CGRect? {
        guard let fold = window.bentFold, fold.height > fold.width, fold.minX > content.minX, fold.maxX < content.maxX else { return nil }
        return fold
    }

    public func panes(_ kind: NativeScreenKind) -> NativePanes {
        switch kind {
        case .guided:
            guard let fold = verticalFold else { return NativePanes(primary: content) }
            return NativePanes(primary: span(fold.maxX, content.maxX))
        case .list:
            guard splits else { return NativePanes(primary: content) }
            if let fold = verticalFold {
                return NativePanes(primary: span(content.minX, fold.minX), detail: span(fold.maxX, content.maxX))
            }
            let list = min(max(content.width * 0.4, 320), 400)
            return NativePanes(primary: span(content.minX, content.minX + list), detail: span(content.minX + list, content.maxX))
        case .wide:
            if splits, let fold = verticalFold {
                return NativePanes(primary: span(content.minX, fold.minX), detail: span(fold.maxX, content.maxX))
            }
            let remaining = content.width - Self.wideDetailWidth
            guard splits, remaining >= Self.wideContentWidth else { return NativePanes(primary: content) }
            return NativePanes(primary: span(content.minX, content.minX + remaining), detail: span(content.minX + remaining, content.maxX))
        }
    }

    public func heightWithoutKeyboard(below top: CGFloat) -> CGFloat {
        let bar = navigation == .bottomBar ? Self.bottomBarHeight : 0
        return max(0, min(content.maxY, window.size.height - window.bottom - bar) - top)
    }

    public var dialogArea: CGRect {
        guard let fold = window.bentFold else { return CGRect(origin: .zero, size: window.size) }
        if let largerHalf { return largerHalf }
        return CGRect(x: fold.maxX, y: 0, width: window.size.width - fold.maxX, height: window.size.height)
    }

    public var outsideDialogArea: CGRect? {
        guard let fold = window.bentFold else { return nil }
        let size = window.size, area = dialogArea
        if fold.height > fold.width { return CGRect(x: 0, y: 0, width: area.minX, height: size.height) }
        return area.minY > 0 ? CGRect(x: 0, y: 0, width: size.width, height: area.minY)
            : CGRect(x: 0, y: area.maxY, width: size.width, height: size.height - area.maxY)
    }

    private func span(_ from: CGFloat, _ to: CGFloat) -> CGRect {
        CGRect(x: from, y: content.minY, width: max(0, to - from), height: content.height)
    }
}
