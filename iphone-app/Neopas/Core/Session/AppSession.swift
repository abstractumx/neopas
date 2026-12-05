import AuthenticationServices
import Foundation
import Observation

/// Who is signed in on this phone. Views read `user`; everything that needs the token asks `api`.
@MainActor
@Observable
final class AppSession {
    private(set) var user: User?
    private(set) var token: String? = AppSession.savedToken()

    private static func savedToken() -> String? {
        #if DEBUG
        // Automated checks start signed out: launch argument `-uiTestReset YES`.
        if UserDefaults.standard.bool(forKey: "uiTestReset") { Keychain.save(nil) }
        #endif
        return Keychain.read()
    }
    /// Goes up each time the app comes to the front; screens reload when it changes, so a screen
    /// that failed (no permission yet, no Wi-Fi) recovers without the person doing anything.
    private(set) var wake = 0
    func woke() { wake += 1 }

    /// Festivals whose early-bird list this account is on (event slugs).
    private(set) var earlyBirds: Set<String> = []
    /// Events that fit what the person said they like, best first, each with why.
    private(set) var recommendations: [Recommendations.Item] = []
    /// A valid pass also gives early access, without joining a list.
    private(set) var holdsPass = false

    var api: APIClient { APIClient(token: token) }
    var isSignedIn: Bool { user != nil }
    /// May buy: signed in (Apple confirms who the person is) and legal age confirmed.
    var canBuy: Bool { user?.emailVerified == true && user?.ageConfirmed == true }

    /// Called at launch and when the app returns to the front: is the saved session still good?
    func refresh() async {
        guard token != nil else { return }
        await checkAppleCredential()
        guard token != nil else { return }
        do {
            user = try await api.get("/api/v1/me")
            await loadPersonal()
        } catch let error as APIError where error.status == 401 {
            store(nil)
        } catch {
            // Offline: keep what we have, the next call will say so.
        }
    }

    /// The account's own lists. Each is optional: a failure leaves the last known answer.
    private func loadPersonal() async {
        guard user != nil else { return }
        if let list: EarlyBirdList = try? await api.get("/api/v1/me/early-birds") { earlyBirds = Set(list.events) }
        if let found: Recommendations = try? await api.get("/api/v1/me/recommendations") { recommendations = found.events }
        do {
            let pass: MyPass? = try await api.get("/api/v1/me/pass")
            holdsPass = pass != nil
        } catch {}
    }

    /// Why an event is suggested to this person ("genre", "city", "night_type", "age"); empty when it is not.
    func reasons(for slug: String) -> [String] {
        recommendations.first { $0.slug == slug }?.reasons ?? []
    }

    /// May buy during a festival's early window: on its list, or holding a pass.
    func hasEarlyAccess(to slug: String) -> Bool { holdsPass || earlyBirds.contains(slug) }

    /// Saves the optional taste answers (all of them may be empty).
    func saveTaste(_ taste: Profile) async throws {
        let body = ProfileInput(genres: taste.genres, ageGroup: taste.ageGroup, nightTypes: taste.nightTypes, cities: taste.cities)
        user = try await api.put("/api/v1/me/profile", body: body)
        if let found: Recommendations = try? await api.get("/api/v1/me/recommendations") { recommendations = found.events }
    }

    /// Joins or leaves a festival's early-bird list.
    func setEarlyBird(_ slug: String, joined: Bool) async throws {
        let path = "/api/v1/events/\(slug)/early-bird"
        let state: EarlyBirdState = joined ? try await api.post(path) : try await api.delete(path)
        if state.joined { earlyBirds.insert(slug) } else { earlyBirds.remove(slug) }
    }

    /// Sets the account's name. Sign in with Apple shares it only the first time, so it may be missing.
    func updateName(_ name: String) async throws {
        struct Body: Encodable { let name: String }
        user = try await api.patch("/api/v1/me", body: Body(name: name))
    }

    /// Sign in with Apple: Apple's signed identity token and the random value this request was tied to.
    /// `appleUserID` is Apple's stable id for this person and app, kept to notice when they stop using Apple ID with us.
    func signInWithApple(identityToken: String, nonce: String, name: String?, appleUserID: String) async throws {
        struct Body: Encodable { let identityToken: String; let nonce: String; let name: String? }
        store(try await APIClient().post("/api/v1/auth/apple", body: Body(identityToken: identityToken, nonce: nonce, name: name)))
        UserDefaults.standard.set(appleUserID, forKey: Self.appleUserKey)
    }

    private static let appleUserKey = "appleUserID"

    /// A session that came from Sign in with Apple ends when the person stops using Apple ID with
    /// the app (Settings > Apple ID > Sign in with Apple) or signs in to another Apple ID, as Apple asks.
    /// Offline or unknown: nothing changes.
    func checkAppleCredential() async {
        guard token != nil, let id = UserDefaults.standard.string(forKey: Self.appleUserKey) else { return }
        guard let state = try? await ASAuthorizationAppleIDProvider().credentialState(forUserID: id) else { return }
        if state == .revoked || state == .notFound { await signOut() }
    }

    /// The legal-age confirmation a new account owes once before it can buy.
    /// (No marketing question: NEOPAS sends no e-mail. Older servers still expect the field.)
    func confirmAge() async throws {
        struct Body: Encodable { let ageConfirmed: Bool; let marketingOptIn: Bool }
        user = try await api.post("/api/v1/me/complete", body: Body(ageConfirmed: true, marketingOptIn: false))
    }

    #if DEBUG
    /// Automated checks only (launch argument `-uiTestSignIn YES`, optional `-uiTestName "…"`): a new
    /// account that may buy, from the development server's test sign-in. Sign in with Apple needs a
    /// real person, so the checks use this instead. The server refuses it in production.
    func signInForTests(name: String?) async throws {
        struct Body: Encodable { let name: String? }
        store(try await APIClient().post("/api/v1/auth/dev", body: Body(name: name)))
    }
    #endif

    /// True when this phone signed in with Apple: deleting the account then asks Apple to confirm.
    var signedInWithApple: Bool { UserDefaults.standard.string(forKey: Self.appleUserKey) != nil }

    /// Deletes the account on the site (with Apple's tokens revoked when `appleCode` is given), forgets
    /// what this phone kept for it and signs out. True when Apple confirmed the revocation.
    func deleteAccount(appleCode: String?) async throws -> Bool {
        struct Body: Encodable { let confirm: Bool; let appleAuthorizationCode: String? }
        struct Deleted: Decodable { let status: String; let appleRevoked: Bool }
        let deleted: Deleted = try await api.post("/api/v1/me/delete", body: Body(confirm: true, appleAuthorizationCode: appleCode))
        if let id = user?.id {
            LocalStore.shared.save([MyOrder](), for: id)
            LocalStore.shared.save(nil as MyPass?, for: id)
        }
        store(nil)
        return deleted.appleRevoked
    }

    func signOut() async {
        let _: Status? = try? await api.post("/api/v1/auth/logout")
        store(nil)
    }

    private func store(_ session: SessionInfo?) {
        token = session?.token
        user = session?.user
        Keychain.save(session?.token)
        if session == nil {
            UserDefaults.standard.removeObject(forKey: Self.appleUserKey)
            earlyBirds = []
            recommendations = []
            holdsPass = false
        } else {
            Task { await loadPersonal() }
        }
    }
}
