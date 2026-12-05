import Foundation

/// A refusal from the site: `code` is stable and meant for the program, `message` can be shown.
struct APIError: LocalizedError {
    let code: String
    let message: String
    let status: Int
    var errorDescription: String? { message }

    /// The site did not answer. For a site on the local network (test builds) the usual cause is
    /// the iPhone's Local Network permission, which every newly installed app has to be given again.
    static var offline: APIError {
        let host = APIClient.baseURL.host ?? ""
        let local = host.hasSuffix(".local") || host == "localhost" || host.hasPrefix("192.168.") || host.hasPrefix("10.") || host.hasPrefix("172.")
        let hint = local
            ? "Cannot reach the site at \(APIClient.baseURL.absoluteString). On the iPhone open Settings → Privacy & Security → Local Network and switch NEOPAS on; the Mac must be awake, on the same Wi-Fi, with the site running."
            : "Cannot reach the site. Check the connection."
        return APIError(code: "offline", message: hint, status: 0)
    }
}

/// The one place that talks to the site's JSON API (`/api/v1`, see website/shared/contract.ts).
struct APIClient {
    private struct Envelope<T: Decodable>: Decodable {
        struct Pagination: Decodable { let nextCursor: String? }
        let data: T
        let pagination: Pagination?
    }
    private struct ErrorEnvelope: Decodable {
        struct Body: Decodable { let code: String; let message: String }
        let error: Body
    }

    static let serverKey = "serverURL"

    /// The site's address: the one typed in Account > Server if any, otherwise the build setting API_BASE_URL.
    static var baseURL: URL {
        let stored = UserDefaults.standard.string(forKey: serverKey)?.trimmingCharacters(in: .whitespaces) ?? ""
        let built = Bundle.main.object(forInfoDictionaryKey: "APIBaseURL") as? String ?? ""
        return URL(string: stored.isEmpty ? built : stored) ?? URL(string: "https://neopas.com")!
    }

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()
    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return e
    }()
    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral   // no cookies: the app signs in with a bearer token
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: c)
    }()

    var token: String?

    func get<T: Decodable>(_ path: String, query: [String: String?] = [:]) async throws -> T {
        try await send("GET", path, query: query, body: Optional<Empty>.none).data
    }

    /// One page of a list endpoint and the cursor of the next page (nil at the end).
    func page<T: Decodable>(_ path: String, query: [String: String?] = [:]) async throws -> (items: [T], next: String?) {
        let envelope: Envelope<[T]> = try await send("GET", path, query: query, body: Optional<Empty>.none)
        return (envelope.data, envelope.pagination?.nextCursor)
    }

    func post<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        try await send("POST", path, body: body).data
    }

    func post<T: Decodable>(_ path: String) async throws -> T {
        try await send("POST", path, body: Empty()).data
    }

    func put<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        try await send("PUT", path, body: body).data
    }

    func patch<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        try await send("PATCH", path, body: body).data
    }

    func delete<T: Decodable>(_ path: String) async throws -> T {
        try await send("DELETE", path, body: Optional<Empty>.none).data
    }

    private func send<T: Decodable, B: Encodable>(_ method: String, _ path: String, query: [String: String?] = [:], body: B?) async throws -> Envelope<T> {
        var parts = URLComponents(url: Self.baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        let items = query.compactMap { key, value in value.map { URLQueryItem(name: key, value: $0) } }
        if !items.isEmpty { parts.queryItems = items }
        var request = URLRequest(url: parts.url!)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try Self.encoder.encode(body)
        }
        let data: Data, response: URLResponse
        do {
            (data, response) = try await Self.session.data(for: request)
        } catch {
            #if DEBUG
            // Test builds say why, on the console Xcode shows: permission, name not found, refused, timed out.
            let why = error as NSError
            print("NEOPAS cannot reach \(request.url?.absoluteString ?? "?"): \(why.domain) \(why.code) \(why.localizedDescription) \(why.userInfo["_NSURLErrorNWPathKey"] ?? "")")
            #endif
            throw APIError.offline
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            if let refusal = try? Self.decoder.decode(ErrorEnvelope.self, from: data) {
                throw APIError(code: refusal.error.code, message: refusal.error.message, status: status)
            }
            throw APIError(code: "unexpected", message: "The site answered with an error (\(status)).", status: status)
        }
        do {
            return try Self.decoder.decode(Envelope<T>.self, from: data)
        } catch {
            throw APIError(code: "unreadable", message: "The site's answer could not be read. The app may need an update.", status: status)
        }
    }
}
