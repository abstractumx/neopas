import SwiftUI
import CoreImage.CIFilterBuiltins

enum Format {
    /// 1500 + "eur" -> "€15.00". The number of decimals comes from the currency (JPY has none).
    static func money(_ money: Money, times quantity: Int = 1) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = money.currency.uppercased()
        let divisor = pow(10.0, Double(f.maximumFractionDigits))
        return f.string(from: NSNumber(value: Double(money.amount * quantity) / divisor)) ?? "\(money.amount) \(money.currency)"
    }

    private static let dayParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    private static let dayPrinter: DateFormatter = {
        let f = DateFormatter()
        f.timeZone = TimeZone(identifier: "UTC")   // the day is the venue's calendar day: never shift it
        f.setLocalizedDateFormatFromTemplate("EEE d MMM yyyy")
        return f
    }()

    /// "2027-01-30" -> "Sat, 30 Jan 2027"; a range when the event lasts several days.
    static func day(_ date: String, to end: String? = nil) -> String {
        func one(_ s: String) -> String { dayParser.date(from: s).map(dayPrinter.string) ?? s }
        if let end, end != date { return "\(one(date)) – \(one(end))" }
        return one(date)
    }

    /// A moment at the venue: "2027-02-01T09:00:00Z" + "Europe/Rome" -> "1 Feb 2027, 10:00".
    static func moment(_ iso: String, timezone: String) -> String {
        guard let date = ISO8601DateFormatter.flexible(iso) else { return iso }
        let f = DateFormatter()
        f.timeZone = TimeZone(identifier: timezone) ?? .current
        f.dateStyle = .medium
        f.timeStyle = .short
        return f.string(from: date)
    }

    /// "25-34" -> "25–34" (an en dash reads as a range).
    static func ages(_ range: String) -> String { range.replacingOccurrences(of: "-", with: "–") }

    /// Server words are lower case ("techno"); a list row starts with a capital.
    static func title(_ word: String) -> String { word.prefix(1).uppercased() + word.dropFirst() }

    /// Why an event is suggested, in words: ["genre", "city"] -> "your music and your city".
    static func reasons(_ codes: [String]) -> String {
        let words = ["genre": "your music", "city": "your city", "night_type": "your kind of night", "age": "your age group"]
        return ListFormatter.localizedString(byJoining: codes.compactMap { words[$0] })
    }

    static func place(_ city: String, _ country: String) -> String {
        let name = Locale.current.localizedString(forRegionCode: country) ?? country
        return [city, name].filter { !$0.isEmpty }.joined(separator: ", ")
    }

    /// The ticket's QR code: the same content the website shows (the ticket code). Staff scan it at the door.
    static func qr(_ code: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(code.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 12, y: 12)),
              let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: image)
    }
}
