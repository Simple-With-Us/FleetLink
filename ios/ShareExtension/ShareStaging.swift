import Foundation
import UniformTypeIdentifiers

/// Owns the private working directory for one share sheet invocation.
final class ShareStaging: Sendable {
    private let directory: URL

    init() throws {
        directory = FileManager.default.temporaryDirectory.appending(path: "FleetLink-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
    }

    deinit {
        try? FileManager.default.removeItem(at: directory)
    }

    func copyCoordinatedFile(_ source: URL, preferredName: String?, type: UTType?, remaining: Int) throws -> ShareIntake.Part {
        let scope = source.startAccessingSecurityScopedResource()
        defer { if scope { source.stopAccessingSecurityScopedResource() } }

        var coordinationError: NSError?
        var result: Result<ShareIntake.Part, Error>?
        NSFileCoordinator().coordinate(readingItemAt: source, options: .withoutChanges, error: &coordinationError) { url in
            result = Result { try copyFile(url, preferredName: preferredName, type: type, remaining: remaining) }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw CocoaError(.fileReadUnknown) }
        return try result.get()
    }

    func copyFile(_ source: URL, preferredName: String?, type: UTType?, remaining: Int) throws -> ShareIntake.Part {
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .contentTypeKey])
        guard values.isRegularFile == true else { throw CocoaError(.fileReadUnknown) }
        if let size = values.fileSize, size > remaining { throw ShareIntakeError.sizeLimit }

        let name = fileName(source, preferredName: preferredName, type: type)
        let effectiveType = UTType(filenameExtension: (name as NSString).pathExtension)
        let registeredMIME = type == .data || type == .item ? nil : type?.preferredMIMEType
        let mime = registeredMIME ?? effectiveType?.preferredMIMEType
            ?? values.contentType?.preferredMIMEType ?? "application/octet-stream"
        let file = try emptyFile()
        do {
            let output = try FileHandle(forWritingTo: file)
            defer { try? output.close() }
            let bytes = try copy(source, to: output, limit: remaining)
            return ShareIntake.Part(name: name, mimeType: mime, file: file, bytes: bytes)
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw error
        }
    }

    func text(_ string: String, name: String, remaining: Int) throws -> ShareIntake.Part {
        let bytes = string.utf8.count
        guard bytes <= remaining else { throw ShareIntakeError.sizeLimit }
        let file = directory.appending(path: UUID().uuidString)
        try Data(string.utf8).write(to: file)
        return ShareIntake.Part(name: name, mimeType: "text/plain; charset=utf-8", file: file, bytes: bytes)
    }

    func multipart(parts: [ShareIntake.Part], fields: [(String, String)], boundary: String) throws -> URL {
        let file = try emptyFile()
        let handle = try FileHandle(forWritingTo: file)
        defer { try? handle.close() }
        func write(_ string: String) throws {
            try handle.write(contentsOf: Data(string.utf8))
        }
        for part in parts {
            try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"files\"; filename=\"\(part.name)\"\r\nContent-Type: \(part.mimeType)\r\n\r\n")
            _ = try copy(part.file, to: handle, limit: part.bytes)
            try write("\r\n")
        }
        for (name, value) in fields {
            try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        try write("--\(boundary)--\r\n")
        return file
    }

    private func emptyFile() throws -> URL {
        let file = directory.appending(path: UUID().uuidString)
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        return file
    }

    private func copy(_ file: URL, to output: FileHandle, limit: Int) throws -> Int {
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        var bytes = 0
        while let chunk = try input.read(upToCount: min(64 * 1024, limit - bytes + 1)), !chunk.isEmpty {
            bytes += chunk.count
            guard bytes <= limit else { throw ShareIntakeError.sizeLimit }
            try output.write(contentsOf: chunk)
        }
        return bytes
    }

    private func fileName(_ source: URL, preferredName: String?, type: UTType?) -> String {
        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\\"%"))
        let original = source.lastPathComponent
        let suggested = preferredName.flatMap { $0.isEmpty ? nil : $0 }
        let raw = suggested ?? original
        var name = raw.components(separatedBy: invalid).joined(separator: "_").trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty || name == "." || name == ".." { name = "file" }

        let path = name as NSString
        var ext = path.pathExtension
        if ext.isEmpty {
            ext = source.pathExtension.isEmpty ? (type?.preferredFilenameExtension ?? "") : source.pathExtension
            ext = ext.components(separatedBy: invalid).joined(separator: "_")
        }
        let base = path.deletingPathExtension
        let shortenedBase = String(base.prefix(120))
        return ext.isEmpty ? shortenedBase : "\(shortenedBase).\(String(ext.prefix(40)))"
    }
}
