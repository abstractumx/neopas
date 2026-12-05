import SafariServices
import SwiftUI

struct WebPage: Identifiable {
    let url: URL
    var id: String { url.absoluteString }
}

/// The system's in-app browser: used for Stripe's payment page and organisers' official sites,
/// so the app never sees card details or third-party pages' content.
struct SafariView: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context: Context) -> SFSafariViewController {
        return SFSafariViewController(url: url)
    }

    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}
