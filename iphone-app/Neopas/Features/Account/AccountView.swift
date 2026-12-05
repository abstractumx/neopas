import AuthenticationServices
import CryptoKit
import SwiftUI

/// Sign in, create an account, confirm it with the code from the e-mail, sign out.
struct AccountView: View {
    enum Mode { case signIn, signUp }

    /// True when shown over another screen: adds the Done button that closes it.
    var asSheet = false

    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var mode = Mode.signIn
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var adult = false
    @State private var marketing = false
    @State private var code = ""
    @State private var busy = false
    @State private var error: String?
    @State private var notice: String?
    @State private var page: WebPage?
    @State private var appleNonce = ""
    @State private var taste = Profile()
    @State private var choices: CatalogueChoices?
    @State private var newName = ""
    @State private var editingName = false
    @State private var showPassQR = false
    /// The account that chose "Not now" on the taste questions, so they are not asked again on this phone.
    @AppStorage("tasteSkippedBy") private var tasteSkippedBy = ""
    @AppStorage(APIClient.serverKey) private var server = ""

    var body: some View {
        NavigationStack {
            Form {
                if let notice { Section { Notice(text: notice) } }
                if let error { Section { Notice(text: error, error: true) } }
                if let user = session.user {
                    if !user.emailVerified { confirm(user) } else if !user.ageConfirmed { age } else if asksTaste(user) { tasteStep(user) } else { profile(user) }
                } else {
                    credentials
                }
                #if DEBUG
                serverSetting
                #endif
            }
            .navigationTitle(title)
            .toolbar {
                if asSheet {
                    ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() } }
                }
            }
            .sheet(item: $page) { SafariView(url: $0.url).ignoresSafeArea() }
            .task(id: session.user?.id) {
                guard let user = session.user else { return }
                taste = user.profile ?? Profile()
                choices = try? await session.api.get("/api/v1/filters")
            }
        }
    }

    private var title: String {
        if let user = session.user { return user.emailVerified && user.ageConfirmed && asksTaste(user) ? "Your taste" : "Account" }
        return mode == .signIn ? "Sign in" : "Create account"
    }

    /// Once, right after the account is ready: the optional questions about what the person likes.
    private func asksTaste(_ user: User) -> Bool {
        user.profile?.completed == false && tasteSkippedBy != user.id
    }

    @ViewBuilder private func tasteStep(_ user: User) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Label("Tell us what you like", systemImage: "sparkles").font(.headline)
                Text("A few optional questions, so the nights that fit you come first.")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
        }
        TasteSections(taste: $taste, choices: choices)
        Section {
            VStack(spacing: 12) {
                ActionButton(title: "Save", busy: busy) { Task { await run { try await session.saveTaste(taste) } } }
                    .accessibilityIdentifier("taste-save")
                ActionButton(title: "Not now", prominent: false, busy: busy) {
                    Task {
                        busy = true
                        defer { busy = false }
                        // Saved on the account, so the website does not ask again either; offline, remember it here.
                        do { try await session.saveTaste(Profile()) } catch { tasteSkippedBy = user.id }
                    }
                }
                    .accessibilityIdentifier("taste-skip")
            }
            .buttonRow()
        }
    }

    /// Sign in with Apple: one tap, no password, and Apple's "Hide My E-mail" if the person wants it.
    private var appleButton: some View {
        SignInWithAppleButton(mode == .signIn ? .signIn : .signUp) { request in
            // A fresh random value per attempt: Apple gets its SHA-256, the site gets the value itself.
            appleNonce = (0..<2).map { _ in UUID().uuidString }.joined()
            request.requestedScopes = [.fullName, .email]
            request.nonce = SHA256.hash(data: Data(appleNonce.utf8)).map { String(format: "%02x", $0) }.joined()
        } onCompletion: { result in
            switch result {
            case .success(let authorization):
                guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                      let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }) else {
                    error = "Sign in with Apple did not complete. Please try again."
                    return
                }
                // Apple gives the name only the first time, and only to the app.
                let name = credential.fullName.map { PersonNameComponentsFormatter().string(from: $0) }
                Task { await run { try await session.signInWithApple(identityToken: token, nonce: appleNonce, name: name?.isEmpty == false ? name : nil, appleUserID: credential.user) } }
            case .failure(let failure):
                if (failure as? ASAuthorizationError)?.code != .canceled { error = "Sign in with Apple did not complete. Please try again." }
            }
        }
        .signInWithAppleButtonStyle(scheme == .dark ? .white : .black)
        .frame(height: 50)
        .id("\(scheme)-\(mode)")   // the system button does not restyle itself
    }

    /// Accounts created with Apple confirm their age once, here, before they can buy.
    @ViewBuilder private var age: some View {
        Section {
            Toggle("I am of legal age (18 or over)", isOn: $adult)
            Toggle("Send me news about events (optional)", isOn: $marketing)
        } header: {
            Text("One last step")
        } footer: {
            Text("Tickets are sold to adults only. Confirm that you are of legal age to finish creating your account.")
        }
        Section {
            ActionButton(title: "Continue", busy: busy) {
                if adult { Task { await run { try await session.confirmAge(marketing: marketing) } } } else { error = "You must confirm that you are of legal age (18 or over)." }
            }
            .buttonRow()
        }
        Section { signOutButton }
    }

    @ViewBuilder private var credentials: some View {
        Section {
            appleButton.buttonRow()
        }
        Section {
            Picker("Mode", selection: $mode) {
                Text("Sign in").tag(Mode.signIn)
                Text("Create account").tag(Mode.signUp)
            }
            .pickerStyle(.segmented)
            .buttonRow()
        } header: {
            Text("Or with your e-mail")
        }
        Section {
            if mode == .signUp {
                TextField("Name", text: $name).textContentType(.name)
            }
            TextField("E-mail", text: $email)
                .textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField("Password", text: $password)
                .textContentType(passwordType)
        } footer: {
            if mode == .signUp { Text("At least 10 characters.") }
        }
        if mode == .signUp {
            Section {
                Toggle("I am of legal age (18 or over)", isOn: $adult)
                Toggle("Send me news about events (optional)", isOn: $marketing)
            }
        }
        Section {
            ActionButton(title: mode == .signIn ? "Sign in" : "Create account", busy: busy) { Task { await submit() } }
                .accessibilityIdentifier("account-submit")
                .buttonRow()
        }
        Section {
            if mode == .signIn {
                Button { open("/forgot") } label: { Label("Forgot your password?", systemImage: "key") }
            } else {
                Button { open("/legal/terms") } label: { Label("Terms and privacy", systemImage: "doc.text") }
            }
        }
    }

    @ViewBuilder private func confirm(_ user: User) -> some View {
        Section {
            TextField("000000", text: $code)
                .keyboardType(.numberPad).textContentType(.oneTimeCode)
                .font(.title2.monospaced()).multilineTextAlignment(.center)
        } header: {
            Text("Confirmation code")
        } footer: {
            Text("We sent a 6-digit code to \(user.email). Enter it to confirm your e-mail address and finish creating your account.")
        }
        if let preview = session.previewCode {
            Section { Notice(text: "Preview only: e-mail sending is not connected yet, so nothing was sent. Your code is \(preview).") }
        }
        Section {
            ActionButton(title: "Confirm my account", busy: busy) { Task { await run { try await session.confirm(code: code); code = ""; notice = "Your e-mail address is confirmed. You can buy tickets now." } } }
                .buttonRow()
        }
        Section {
            Button { Task { await run { try await session.resendCode(); notice = "A new code is on its way. The earlier one no longer works." } } } label: {
                Label("Send me a new code", systemImage: "arrow.clockwise")
            }
            signOutButton
        }
    }

    @ViewBuilder private func profile(_ user: User) -> some View {
        Section {
            if user.name.isEmpty || editingName {
                TextField("Your name", text: $newName)
                    .textContentType(.name)
                    .submitLabel(.done)
                    .accessibilityIdentifier("name-field")
                    .onSubmit { Task { await saveName() } }
                Button("Save name") { Task { await saveName() } }
                    .disabled(busy || newName.trimmingCharacters(in: .whitespaces).isEmpty)
            } else {
                LabeledContent("Name") {
                    HStack {
                        Text(user.name)
                        Button("Edit") { newName = user.name; editingName = true }.buttonStyle(.borderless)
                    }
                }
            }
            LabeledContent("E-mail", value: user.email)
            Label("E-mail confirmed", systemImage: "checkmark.seal.fill").foregroundStyle(.green)
        } footer: {
            if user.name.isEmpty {
                Text("Apple didn't share your name with us (it does so only the first time you use Sign in with Apple). Add it here: the pass is personal and the door checks it against your photo ID.")
            }
        }
        if session.canBuy {
            Section {
                Button { showPassQR = true } label: { Label("My pass QR", systemImage: "qrcode") }
                    .accessibilityIdentifier("account-pass-qr")
                    .fullScreenCover(isPresented: $showPassQR) { EntryCodeView(holderTitle: "My pass QR") }
            } footer: {
                Text(session.holdsPass
                     ? "Show it at the door: staff scan it to find your pass and your reservation for the night."
                     : "Your personal entry QR. Once you have a pass, staff scan it at the door to find your reservation.")
            }
        }
        if let taste = user.profile {
            Section {
                NavigationLink {
                    TasteView()
                } label: {
                    LabeledContent {
                        Text(taste.genres.isEmpty ? "Not set" : taste.genres.map(Format.title).joined(separator: ", ")).lineLimit(1)
                    } label: {
                        Label("My taste", systemImage: "sparkles")
                    }
                }
            } footer: {
                Text("Music, age group, kind of night and cities: optional, used to suggest events.")
            }
        }
        Section {
            Button { open("/account") } label: { Label("Manage my account on the website", systemImage: "safari") }
        } footer: {
            Text("Change your password or marketing choice, or delete your account.")
        }
        Section { signOutButton }
    }

    /// Tells iOS which kind of password this is, so it can offer to save or suggest one.
    private var passwordType: UITextContentType? {
        #if DEBUG
        // The system's "Use Strong Password?" sheet would cover the form during automated checks.
        if UserDefaults.standard.bool(forKey: "uiTestReset") { return nil }
        #endif
        return mode == .signUp ? .newPassword : .password
    }

    private var signOutButton: some View {
        Button(role: .destructive) {
            Task { await session.signOut(); notice = "You are signed out." }
        } label: {
            Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
        }
    }

    #if DEBUG
    /// Test builds only: which computer the app talks to. Empty = the address built into the app.
    private var serverSetting: some View {
        Section {
            TextField(APIClient.baseURL.absoluteString, text: $server)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        } header: {
            Text("Server (test builds)")
        } footer: {
            Text("Now using \(APIClient.baseURL.absoluteString)")
        }
    }
    #endif

    private func open(_ path: String) {
        page = WebPage(url: APIClient.baseURL.appendingPathComponent(path))
    }

    private func submit() async {
        let address = email.trimmingCharacters(in: .whitespaces)
        if mode == .signUp && !adult { error = "You must confirm that you are of legal age (18 or over)."; return }
        await run {
            if mode == .signIn {
                try await session.signIn(email: address, password: password)
            } else {
                try await session.signUp(name: name, email: address, password: password, marketing: marketing)
            }
            password = ""
        }
    }

    private func saveName() async {
        let value = newName.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty else { return }
        await run {
            try await session.updateName(value)
            editingName = false
            notice = "Name saved."
        }
    }

    private func run(_ work: () async throws -> Void) async {
        busy = true
        error = nil
        notice = nil
        defer { busy = false }
        do { try await work() } catch { self.error = error.localizedDescription }
    }
}
