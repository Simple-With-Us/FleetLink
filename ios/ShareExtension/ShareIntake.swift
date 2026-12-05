import Foundation
import UniformTypeIdentifiers

struct ShareIntake {
    static let maxBytes = 20 * 1024 * 1024

    enum Selection {
        case link(URL)
        case files([Part])
    }

    struct Part {
        var name: String
        var mimeType: String
        var file: URL
        var bytes: Int
    }

    private enum Attachment {
        case link(URL)
        case file(Part)
    }

    static func load(_ items: [NSExtensionItem], staging: ShareStaging) async throws -> Selection {
        let count = items.reduce(0) { total, item in
            total + max(item.attachments?.count ?? 0, item.attributedContentText == nil ? 0 : 1)
        }
        guard (1...10).contains(count) else { throw ShareIntakeError.itemCount }

        var parts: [Part] = []
        var usedNames: Set<String> = []
        var remaining = maxBytes
        for item in items {
            let providers = item.attachments ?? []
            if providers.isEmpty, let text = item.attributedContentText?.string {
                if count == 1, let url = linkFromText(text) {
                    guard url.absoluteString.utf8.count <= remaining else { throw ShareIntakeError.sizeLimit }
                    return .link(url)
                }
                let part = try staging.text(text, name: "text-\(parts.count + 1).txt", remaining: remaining)
                parts.append(uniquePart(part, usedNames: &usedNames))
                remaining -= part.bytes
            }
            for provider in providers {
                let index = parts.count + 1
                try Task.checkCancellation()
                let attachment = try await attachment(from: provider, index: index, remaining: remaining, staging: staging)
                try Task.checkCancellation()
                let part: Part
                switch attachment {
                case let .link(url):
                    if count == 1 { return .link(url) }
                    part = try staging.text(url.absoluteString, name: "address-\(index).txt", remaining: remaining)
                case let .file(file):
                    part = file
                }
                parts.append(uniquePart(part, usedNames: &usedNames))
                remaining -= part.bytes
            }
        }
        return .files(parts)
    }

    private static func attachment(from provider: NSItemProvider, index: Int, remaining: Int, staging: ShareStaging) async throws -> Attachment {
        let identifiers = provider.registeredTypeIdentifiers
        let fileURL = UTType.fileURL.identifier
        let webURL = UTType.url.identifier
        let suggestedName = provider.suggestedName
        let hasFileURL = identifiers.contains { UTType($0)?.conforms(to: .fileURL) == true }
        let fileTypes = identifiers.filter { identifier in
            guard let type = UTType(identifier) else { return true }
            return !type.conforms(to: .url) && !type.conforms(to: .plainText)
                && type != .text && type != .data && type != .item
        }
        do {
            // An explicit file URL retains the original file and metadata when it is readable.
            let originalFileURL = hasFileURL ? await loadURL(provider, identifier: fileURL) : nil
            if let url = originalFileURL, url.isFileURL {
                if let part = try fallback({
                    try staging.copyCoordinatedFile(url, preferredName: nil, type: nil, remaining: remaining)
                }) {
                    return .file(part)
                }
            }

            // These are alternative representations of one item. Safari can advertise
            // text and metadata beside the URL; a named file should keep its file representation.
            if provider.hasItemConformingToTypeIdentifier(webURL),
               let url = await loadURL(provider, identifier: webURL) {
                if url.isFileURL {
                    // If the app could not grant access to its file URL, try its other file representations.
                    if url != originalFileURL, let part = try fallback({
                        try staging.copyCoordinatedFile(url, preferredName: nil, type: nil, remaining: remaining)
                    }) {
                        return .file(part)
                    }
                } else {
                    guard isWebURL(url) else { throw ShareIntakeError.invalidLink(index) }
                    guard url.absoluteString.utf8.count <= remaining else { throw ShareIntakeError.sizeLimit }
                    return .link(url)
                }
            }

            let textTypes = identifiers.filter {
                let type = UTType($0)
                return type == .text || type?.conforms(to: .plainText) == true
            }
            let isNamedTextFile = suggestedName.map { !($0 as NSString).pathExtension.isEmpty } ?? false
            let generic = identifiers.filter { $0 == UTType.data.identifier || $0 == UTType.item.identifier }
            let preferredFiles = fileTypes + (hasFileURL || isNamedTextFile ? textTypes : [])
            for identifier in preferredFiles {
                try Task.checkCancellation()
                if let part = try await loadFile(provider, identifier: identifier, name: suggestedName, remaining: remaining, staging: staging) {
                    return .file(part)
                }
            }

            if !hasFileURL, let preferredText = textTypes.first,
               let item = try? await loadItem(provider, identifier: preferredText) {
                let string = (item as? String) ?? (item as? NSAttributedString)?.string
                if let string {
                    if !isNamedTextFile, let url = linkFromText(string) {
                        guard url.absoluteString.utf8.count <= remaining else { throw ShareIntakeError.sizeLimit }
                        return .link(url)
                    }
                    return .file(try staging.text(string, name: "text-\(index).txt", remaining: remaining))
                }
            }

            // Ask opaque providers for their advertised original representation before
            // failing the selection. Using a file representation avoids allocating a full Data buffer.
            let remainingTypes = (hasFileURL || isNamedTextFile ? [] : textTypes) + generic
            for identifier in remainingTypes {
                try Task.checkCancellation()
                if let part = try await loadFile(provider, identifier: identifier, name: suggestedName, remaining: remaining, staging: staging) {
                    return .file(part)
                }
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as ShareIntakeError {
            throw error
        } catch {
            throw ShareIntakeError.unreadable(index)
        }
        throw ShareIntakeError.unreadable(index)
    }

    private static func linkFromText(_ text: String) -> URL? {
        let address = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard address.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
              let url = URL(string: address), isWebURL(url) else { return nil }
        return url
    }

    private static func isWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host else { return false }
        return !host.isEmpty
    }

    private static func loadURL(_ provider: NSItemProvider, identifier: String) async -> URL? {
        if provider.canLoadObject(ofClass: NSURL.self), let url: URL = await withCheckedContinuation({ continuation in
            _ = provider.loadObject(ofClass: NSURL.self) { object, _ in
                continuation.resume(returning: object as? URL)
            }
        }) {
            return url
        }
        guard let item = try? await loadItem(provider, identifier: identifier) else { return nil }
        if let url = item as? URL { return url }
        if let string = item as? String { return URL(string: string) }
        return nil
    }

    private static func loadItem(_ provider: NSItemProvider, identifier: String) async throws -> NSSecureCoding? {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: identifier, options: nil) { item, error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: item) }
            }
        }
    }

    private static func loadFile(_ provider: NSItemProvider, identifier: String, name: String?, remaining: Int, staging: ShareStaging) async throws -> Part? {
        let type = UTType(identifier)
        // Some providers grant coordinated access even when Foundation cannot make a temporary copy.
        for inPlace in [false, true] {
            try Task.checkCancellation()
            let part: Part? = try await withCheckedThrowingContinuation { continuation in
                let stage: @Sendable (URL?) -> Void = { url in
                    let result = Result<Part?, Error> {
                        guard let url else { return nil }
                        // Provider-owned URLs must be read while this callback is active.
                        return try fallback {
                            if inPlace {
                                return try staging.copyCoordinatedFile(url, preferredName: name, type: type, remaining: remaining)
                            }
                            let scope = url.startAccessingSecurityScopedResource()
                            defer { if scope { url.stopAccessingSecurityScopedResource() } }
                            return try staging.copyFile(url, preferredName: name, type: type, remaining: remaining)
                        }
                    }
                    continuation.resume(with: result)
                }
                if inPlace {
                    _ = provider.loadInPlaceFileRepresentation(forTypeIdentifier: identifier) { url, _, _ in stage(url) }
                } else {
                    _ = provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, _ in stage(url) }
                }
            }
            if let part { return part }
        }
        return nil
    }

    private static func fallback<T>(_ operation: () throws -> T) throws -> T? {
        do {
            return try operation()
        } catch ShareIntakeError.sizeLimit {
            throw ShareIntakeError.sizeLimit
        } catch {
            return nil
        }
    }

    private static func uniquePart(_ part: Part, usedNames: inout Set<String>) -> Part {
        var result = part
        var suffix = 2
        while !usedNames.insert(result.name.lowercased()).inserted {
            let path = part.name as NSString
            let ext = path.pathExtension
            result.name = "\(path.deletingPathExtension)-\(suffix)" + (ext.isEmpty ? "" : ".\(ext)")
            suffix += 1
        }
        return result
    }
}

enum ShareIntakeError: LocalizedError {
    case itemCount
    case sizeLimit
    case unreadable(Int)
    case invalidLink(Int)

    var errorDescription: String? {
        switch self {
        case .itemCount:
            return "Share 1 to 10 files, links or text items at a time."
        case .sizeLimit:
            return "Share up to 20 MB at a time from this extension.  Use FleetLink for larger uploads."
        case let .unreadable(index):
            return "FleetLink couldn’t read item \(index).  Try saving it to Files and sharing it again."
        case let .invalidLink(index):
            return "Item \(index) isn’t an HTTP or HTTPS link.  Try sharing it as text."
        }
    }
}
