import SwiftUI
import UIKit

/// Warm minimalist Light/Dark palette matching the unified ProxyBridge design system.
enum PBTheme {
    private static func dynamic(light: UInt32, dark: UInt32, lightAlpha: CGFloat = 1, darkAlpha: CGFloat = 1) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? dark : light
            let alpha = traits.userInterfaceStyle == .dark ? darkAlpha : lightAlpha
            let r = CGFloat((hex >> 16) & 0xFF) / 255.0
            let g = CGFloat((hex >> 8) & 0xFF) / 255.0
            let b = CGFloat(hex & 0xFF) / 255.0
            return UIColor(red: r, green: g, blue: b, alpha: alpha)
        })
    }

    static let canvas = dynamic(light: 0xF7F6F3, dark: 0x18181A)
    static let card = dynamic(light: 0xFFFFFF, dark: 0x222226)
    static let cardSubtle = dynamic(light: 0xF0EEE9, dark: 0x2A2A30)
    static let border = dynamic(light: 0xE7E5DF, dark: 0x323238)

    static let accent = dynamic(light: 0xD97757, dark: 0xE08666)
    static let accentSoft = dynamic(light: 0xD97757, dark: 0xE08666, lightAlpha: 0.14, darkAlpha: 0.20)

    static let textPrimary = dynamic(light: 0x1F1E1C, dark: 0xF3F2EE)
    static let textSecondary = dynamic(light: 0x6B6860, dark: 0xA09E96)

    // Semantic action / status pill colors
    static let proxyFg = dynamic(light: 0x1F7A4C, dark: 0x63C58F)
    static let proxyBg = dynamic(light: 0xE8F5EE, dark: 0x1F7A4C, lightAlpha: 1, darkAlpha: 0.22)

    static let directFg = dynamic(light: 0x5C6370, dark: 0xB4BAC6)
    static let directBg = dynamic(light: 0xEFEFEA, dark: 0x32343A)

    static let blockFg = dynamic(light: 0xB53D3D, dark: 0xEC7E7E)
    static let blockBg = dynamic(light: 0xFCECEC, dark: 0xB53D3D, lightAlpha: 1, darkAlpha: 0.22)

    static let warnFg = dynamic(light: 0xA66316, dark: 0xE3B05E)
    static let warnBg = dynamic(light: 0xFDF3E3, dark: 0xA66316, lightAlpha: 1, darkAlpha: 0.22)

    static let statusDotOn = dynamic(light: 0x238E58, dark: 0x56C285)
    static let statusDotConnecting = dynamic(light: 0xC67B1F, dark: 0xE3B05E)
    static let statusDotOff = dynamic(light: 0x8F8C84, dark: 0x6D6B65)

    static func colors(for action: RuleAction) -> (fg: Color, bg: Color) {
        switch action {
        case .proxy: return (proxyFg, proxyBg)
        case .direct: return (directFg, directBg)
        case .block: return (blockFg, blockBg)
        }
    }
}

struct SemanticPill: View {
    let text: String
    let fg: Color
    let bg: Color

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(fg)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Capsule().fill(bg))
            .lineLimit(1)
    }
}

struct WarmCardModifier: ViewModifier {
    var cornerRadius: CGFloat = 14
    var padding: CGFloat = 16

    func body(content: Content) -> some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(PBTheme.card)
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(PBTheme.border, lineWidth: 1)
            )
    }
}

extension View {
    func warmCard(cornerRadius: CGFloat = 14, padding: CGFloat = 16) -> some View {
        modifier(WarmCardModifier(cornerRadius: cornerRadius, padding: padding))
    }
}
