import Foundation
import SwiftUI
import Combine

public enum ArtifactLoadState: Sendable {
    case idle
    case invalidClipLink
    case loading(URL)
    case loaded(ShareArtifact)
    case locked(URL)
    case redirect(from: URL, to: URL)
    case expired
    case notFound
    case failure(String)
}

/// Stops a redirect so the viewer can show where a short link goes.
private final class RedirectHalt: NSObject, URLSessionTaskDelegate {
    var nextURL: URL?

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        nextURL = request.url
        completionHandler(nil)
    }
}

@MainActor
public final class ArtifactLoader: ObservableObject {
    public enum ItemState {
        case ready
        case loading
        case failed(String)
    }

    @Published public private(set) var state: ArtifactLoadState = .idle
    @Published public private(set) var requestedURL: URL?
    @Published public private(set) var itemState: ItemState = .ready
    @Published public var selectedItem: ArtifactItem?
    @Published public private(set) var itemContent: String?
    @Published public private(set) var itemData: Data?
    @Published public private(set) var lockMessage: String?

    private var activePassword: String?
    private var requestID = UUID()

    public init() {}

    public func retry() async {
        guard let requestedURL else { return }
        await load(url: requestedURL, password: activePassword)
    }

    func openClipLink(_ url: URL?) async {
        guard let url, FleetLinkArtifactURL.isClipShare(url) else {
            requestID = UUID()
            requestedURL = nil
            activePassword = nil
            resetFile()
            state = .invalidClipLink
            return
        }

        // SwiftUI can deliver the same invocation through either entry point.
        // Keep the current result and let the reader's retry action reload it.
        guard requestedURL != url else { return }
        await load(url: url)
    }

    public func load(url: URL, password: String? = nil) async {
        let id = UUID()
        requestID = id
        if requestedURL != url {
            requestedURL = url
        }

        let trimmedPassword = password?.trimmingCharacters(in: .whitespacesAndNewlines)
        let providedPassword = (trimmedPassword?.isEmpty == false) ? trimmedPassword : nil
        // Every load replaces the stored share password.  A later fetch must not
        // send the previous share's secret in X-Fleet-Password.
        activePassword = providedPassword
        state = .loading(url)
        resetFile()

        do {
            let (data, http, redirectURL) = try await fetch(url, password: activePassword)
            guard requestID == id else { return }
            if let redirectURL {
                state = .redirect(from: url, to: redirectURL)
                return
            }
            if http.statusCode == 410 {
                state = .expired
                return
            }
            if http.statusCode == 404 {
                let bodyString = String(data: data, encoding: .utf8) ?? ""
                let folded = bodyString.lowercased()
                if folded.contains("link expired") || folded.contains("has expired") {
                    state = .expired
                } else {
                    state = .notFound
                }
                return
            }
            guard (200...299).contains(http.statusCode) else {
                state = .failure("FleetLink could not open that link (error \(http.statusCode)).")
                return
            }

            let bodyString = String(data: data, encoding: .utf8) ?? ""
            if bodyString.contains("Password Required"), bodyString.contains("password") {
                if providedPassword != nil {
                    lockMessage = "That password did not unlock this link.\u{00A0} Try again."
                }
                state = .locked(url)
                return
            }

            let contentType = http.value(forHTTPHeaderField: "Content-Type") ?? ""
            let host = url.host?.lowercased() ?? "fleetlink.online"
            let pathComponents = url.pathComponents.filter { $0 != "/" && !$0.isEmpty }
            let slug = pathComponents.first ?? "share"

            // Current pages use class="file-link" and "Files in /".  Older pages
            // used "Index of /" and a document emoji in the link text.
            if contentType.contains("text/html"),
               bodyString.contains("Index of /") || bodyString.contains("class=\"file-link\"") || bodyString.contains("Files in /") {
                let items = parseDirectoryListing(html: bodyString, baseURL: url)
                let artifact = ShareArtifact(
                    sourceURL: url,
                    domain: host,
                    slug: slug,
                    items: items,
                    isDirectory: true,
                    rawContent: bodyString
                )
                state = .loaded(artifact)
                if let first = items.first {
                    await selectItem(first)
                }
                return
            }

            let fileName = pathComponents.last ?? slug
            let kind = ArtifactKind.detect(url: url, contentType: contentType)
            let item = ArtifactItem(
                name: fileName,
                relativePath: pathComponents.dropFirst().joined(separator: "/"),
                url: url,
                kind: kind,
                size: Int64(data.count)
            )
            let artifact = ShareArtifact(
                sourceURL: url,
                domain: host,
                slug: slug,
                items: [item],
                isDirectory: false,
                rawContent: bodyString.isEmpty ? nil : bodyString,
                rawData: data
            )
            state = .loaded(artifact)
            selectedItem = item
            itemContent = bodyString.isEmpty ? nil : bodyString
            itemData = data
        } catch {
            guard requestID == id else { return }
            state = .failure(FleetLinkCopy.explain(error.localizedDescription))
        }
    }

    private func resetFile() {
        selectedItem = nil
        itemContent = nil
        itemData = nil
        itemState = .ready
        lockMessage = nil
    }

    public func selectItem(_ item: ArtifactItem) async {
        guard case .loaded(let artifact) = state, artifact.items.contains(item) else { return }

        let id = UUID()
        requestID = id
        selectedItem = item
        itemContent = nil
        itemData = nil
        itemState = .loading

        do {
            let (data, http, redirectURL) = try await fetch(item.url, password: activePassword)
            guard requestID == id else { return }
            if let redirectURL {
                state = .redirect(from: item.url, to: redirectURL)
                return
            }
            guard (200...299).contains(http.statusCode) else {
                itemState = .failed("FleetLink could not open this file (error \(http.statusCode)).")
                return
            }
            if let html = String(data: data, encoding: .utf8), html.contains("Password Required"), html.contains("password") {
                state = .locked(item.url)
                return
            }
            itemData = data
            itemContent = String(data: data, encoding: .utf8)
            itemState = .ready
        } catch {
            guard requestID == id else { return }
            itemState = .failed(FleetLinkCopy.explain(error.localizedDescription))
        }
    }

    private func fetch(_ url: URL, password: String?) async throws -> (Data, HTTPURLResponse, URL?) {
        let requestURL = fetchURL(from: url)
        var request = URLRequest(url: requestURL)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 20
        // The share password is a secret for FleetLink hosts only.  A directory
        // listing can name files on other hosts, and the password must never
        // travel to them.
        if let password, PasswordHeaderPolicy.shouldAttachPassword(to: requestURL, password: password) {
            request.setValue(password, forHTTPHeaderField: "X-Fleet-Password")
        }
        let halt = RedirectHalt()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 20
        let session = URLSession(configuration: configuration, delegate: halt, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        if (300...399).contains(http.statusCode) {
            let target = halt.nextURL ?? http.value(forHTTPHeaderField: "Location").flatMap { URL(string: $0, relativeTo: url)?.absoluteURL }
            return (data, http, target)
        }
        return (data, http, nil)
    }

    /// Notes are requested as stored text.  The rendered page stays available without this flag.
    private func fetchURL(from url: URL) -> URL {
        let ext = url.pathExtension.lowercased()
        guard ext == "md" || ext == "markdown" else { return url }
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return url }
        var items = components.queryItems ?? []
        if !items.contains(where: { $0.name == "raw" }) {
            items.append(URLQueryItem(name: "raw", value: "1"))
        }
        components.queryItems = items
        return components.url ?? url
    }

    private func parseDirectoryListing(html: String, baseURL: URL) -> [ArtifactItem] {
        DirectoryListingParser.parse(html: html, baseURL: baseURL)
    }
}

/// Decides whether a fetch may carry the share password.  Only the two
/// FleetLink hosts over HTTPS qualify, so a listing that names files on
/// another host never receives the secret.
enum PasswordHeaderPolicy {
    static func shouldAttachPassword(to url: URL, password: String?) -> Bool {
        guard let password, !password.isEmpty else { return false }
        return FleetLinkArtifactURL.isFirstPartyHTTPS(url)
    }
}

/// Turns a directory listing page into file rows.  Hrefs resolve against the
/// page URL, names have their HTML entities decoded, and each absolute URL
/// appears once even when two href spellings reach the same file.
enum DirectoryListingParser {
    static func parse(html: String, baseURL: URL) -> [ArtifactItem] {
        // Current pages use class="file-link" and a size span.  Older pages put a
        // document emoji in the link text, with or without a size label.
        let patterns = [
            #"class="file-link" href="([^"]+)">([^<]+)(?:\s*<span class="file-size">([^<]*)</span>)?</a>"#,
            #"href="([^"]+)">📄\s*([^<]+)</a>(?:\s*<span class="file-size">([^<]*)</span>)?"#
        ]
        let nsString = html as NSString
        var matches: [NSTextCheckingResult] = []
        for pattern in patterns {
            guard let regex = try? NSRegularExpression(pattern: pattern, options: []) else { continue }
            matches.append(contentsOf: regex.matches(in: html, options: [], range: NSRange(location: 0, length: nsString.length)))
        }

        var seenURLs = Set<String>()
        var items: [ArtifactItem] = []
        for match in matches {
            guard match.numberOfRanges >= 3 else { continue }
            let href = decodeHTMLEntities(nsString.substring(with: match.range(at: 1)))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let name = decodeHTMLEntities(nsString.substring(with: match.range(at: 2)))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let sizeLabel = match.numberOfRanges > 3 && match.range(at: 3).location != NSNotFound
                ? nsString.substring(with: match.range(at: 3)).trimmingCharacters(in: .whitespacesAndNewlines)
                : ""

            guard !href.isEmpty,
                  let fullURL = URL(string: href, relativeTo: baseURL)?.absoluteURL,
                  ["http", "https"].contains(fullURL.scheme?.lowercased() ?? "")
            else { continue }
            guard seenURLs.insert(fullURL.absoluteString).inserted else { continue }

            items.append(ArtifactItem(
                name: name,
                relativePath: href,
                url: fullURL,
                kind: ArtifactKind.detect(url: fullURL),
                size: parseByteLabel(sizeLabel)
            ))
        }

        return items
    }

    /// Decodes the entities a listing can contain: the common named forms and
    /// decimal or hexadecimal numeric forms.  Unknown entities stay as written.
    static func decodeHTMLEntities(_ value: String) -> String {
        guard value.contains("&") else { return value }
        let named: [String: String] = [
            "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{00A0}"
        ]
        var result = ""
        result.reserveCapacity(value.count)
        var rest = Substring(value)
        while let amp = rest.firstIndex(of: "&") {
            result += rest[..<amp]
            let tail = rest[rest.index(after: amp)...]
            guard let semi = tail.firstIndex(of: ";"), tail.distance(from: tail.startIndex, to: semi) <= 10 else {
                result += "&"
                rest = tail
                continue
            }
            let entity = String(tail[..<semi])
            let decoded: String?
            if let replacement = named[entity] {
                decoded = replacement
            } else if entity.hasPrefix("#x") || entity.hasPrefix("#X"),
                      let code = UInt32(entity.dropFirst(2), radix: 16),
                      let scalar = UnicodeScalar(code) {
                decoded = String(scalar)
            } else if entity.hasPrefix("#"),
                      let code = UInt32(entity.dropFirst()),
                      let scalar = UnicodeScalar(code) {
                decoded = String(scalar)
            } else {
                decoded = nil
            }
            if let decoded {
                result += decoded
            } else {
                result += "&" + entity + ";"
            }
            rest = tail[tail.index(after: semi)...]
        }
        result += rest
        return result
    }

    /// Reads the size label printed beside each name in a directory listing.
    static func parseByteLabel(_ label: String) -> Int64? {
        let parts = label.split(separator: " ")
        guard parts.count == 2, let value = Double(parts[0]), value >= 0 else { return nil }
        let multiplier: Double
        switch parts[1].uppercased() {
        case "B": multiplier = 1
        case "KB": multiplier = 1024
        case "MB": multiplier = 1024 * 1024
        case "GB": multiplier = 1024 * 1024 * 1024
        case "TB": multiplier = 1024 * 1024 * 1024 * 1024
        default: return nil
        }
        return Int64((value * multiplier).rounded())
    }
}
