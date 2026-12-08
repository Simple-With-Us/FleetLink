import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

public struct CreateSlugView: View {
    @ObservedObject var portalManager: PortalManager
    var onSelectArtifact: (URL) -> Void
    var onClose: () -> Void

    @EnvironmentObject private var session: SessionManager
    private var activeToken: String { session.apiToken }
    @AppStorage("fleetlink_server_host") private var serverHost: String = "https://fleetlink.online"

    @State private var creationMode: CreationMode = .redirect
    @State private var customSlug: String = ""
    @State private var targetURL: String = ""
    @State private var textFileName: String = "notes.md"
    @State private var textContent: String = ""
    @State private var titleText: String = ""
    @State private var descriptionText: String = ""
    @State private var selectedTTLSeconds: Int = 15552000
    @State private var password: String = ""
    @State private var selectedDomain: String = "fleetlink.online"
    @State private var destination: String = "default"
    private var isTeam: Bool { destination == "team" }
    @State private var selectedTeamId: String = ""
    @State private var teamAccess: String = "edit"
    @State private var pendingFiles: [PendingFile] = []
    @State private var previewFile: PendingFile?
    @State private var photoItems: [PhotosPickerItem] = []
    @State private var previewItem: PhotosPickerItem?
    @State private var showFileImporter = false

    @State private var isSubmitting: Bool = false
    @State private var isLoadingPhotos = false
    @State private var isLoadingPreview = false
    @State private var importError: String?
    @State private var createdURLString: String? = nil
    @State private var errorMessage: String? = nil
    @State private var hasCopied: Bool = false

    enum CreationMode: String, CaseIterable, Identifiable {
        case redirect = "Short Link"
        case note = "Text File"
        case files = "Files"

        var id: String { rawValue }
    }

    struct PendingFile: Identifiable {
        let id = UUID()
        let name: String
        let data: Data
        let mime: String

        var part: UploadPart { UploadPart(fileName: name, content: data, mimeType: mime) }
    }

    struct TTLOption: Identifiable {
        let label: String
        let seconds: Int
        var id: Int { seconds }
    }

    let redirectTTLs: [TTLOption] = [
        TTLOption(label: "24 Hours", seconds: 86400),
        TTLOption(label: "7 Days", seconds: 604800),
        TTLOption(label: "30 Days", seconds: 2592000),
        TTLOption(label: "180 Days (6 Months)", seconds: 15552000),
        TTLOption(label: "Until You Delete It", seconds: 0)
    ]

    let uploadTTLs: [TTLOption] = [
        TTLOption(label: "1 Hour", seconds: 3600),
        TTLOption(label: "6 Hours", seconds: 21600),
        TTLOption(label: "24 Hours", seconds: 86400),
        TTLOption(label: "3 Days", seconds: 259200),
        TTLOption(label: "7 Days", seconds: 604800),
        TTLOption(label: "Until You Delete It", seconds: 0)
    ]

    public init(portalManager: PortalManager, onClose: @escaping () -> Void, onSelectArtifact: @escaping (URL) -> Void) {
        self.portalManager = portalManager
        self.onSelectArtifact = onSelectArtifact
        self.onClose = onClose
    }

    public var body: some View {
        NavigationStack {
            Form {
                if let urlString = createdURLString {
                    Section {
                        VStack(alignment: .leading, spacing: 10) {
                            HStack {
                                Image(systemName: "checkmark.circle.fill")
                                    .foregroundColor(.green)
                                    .font(.title3)
                                Text("Your Link Is Ready")
                                    .font(.headline)
                                    .accessibilityAddTraits(.isHeader)
                            }

                            Text(urlString)
                                .font(.subheadline.monospaced())
                                .foregroundColor(.primary)
                                .textSelection(.enabled)
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color(UIColor.secondarySystemFill))
                                .cornerRadius(8)

                            VStack(alignment: .leading, spacing: 8) {
                                Button {
                                    UIPasteboard.general.string = urlString
                                    hasCopied = true
                                    Task {
                                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                                        hasCopied = false
                                    }
                                } label: {
                                    HStack {
                                        Image(systemName: hasCopied ? "checkmark" : "doc.on.doc")
                                        Text(hasCopied ? "Copied" : "Copy Link")
                                    }
                                    .font(.subheadline.bold())
                                    .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.borderedProminent)

                                if let url = URL(string: urlString) {
                                    ShareLink(item: url) {
                                        Label("Share Link", systemImage: "square.and.arrow.up")
                                            .frame(maxWidth: .infinity)
                                    }
                                    .buttonStyle(.bordered)

                                    Button {
                                        onSelectArtifact(url)
                                    } label: {
                                        Label("View Link", systemImage: "arrow.up.right.square")
                                            .frame(maxWidth: .infinity)
                                    }
                                    .buttonStyle(.bordered)
                                }
                            }
                        }
                        .padding(.vertical, 6)
                    }
                }

                if let importError {
                    Section("Attachment Import") {
                        Label(importError, systemImage: "exclamationmark.triangle.fill")
                        Button("Dismiss") { self.importError = nil }
                    }
                }

                if createdURLString == nil && activeToken.isEmpty {
                    Section {
                        Label("Sign in with a passkey in Settings to publish a link.", systemImage: "person.crop.circle")
                            .foregroundStyle(.secondary)
                    }
                }

                if let err = errorMessage {
                    Section {
                        Label(err, systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline)
                            .foregroundStyle(.primary)
                            .accessibilityLabel("Error.\u{00A0} \(err)")
                    }
                }

                Group {
                    if createdURLString == nil {
                        Section("What to Share") {
                            Picker("Content Type", selection: $creationMode) {
                                ForEach(CreationMode.allCases) { mode in
                                    Text(mode.rawValue).tag(mode)
                                }
                            }
                            .onChange(of: creationMode) { _, newMode in
                                if newMode == .redirect {
                                    selectedTTLSeconds = 15552000
                                } else if selectedTTLSeconds == 15552000 || selectedTTLSeconds == 2592000 {
                                    selectedTTLSeconds = 259200
                                }
                            }
                        }

                        Section {
                            TextField("Slug (Optional)", text: $customSlug)
                                .accessibilityLabel("Link Name (Optional)")
                                .accessibilityHint("The name at the end of your link. Leave blank for an automatic slug.")
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)
                            Text("https://\(selectedDomain)/\(slugPreview)")
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        } header: {
                            Text("Link Slug")
                        } footer: {
                            Text("This name comes after the domain, not the preview title or file name.\u{00A0} Leave it blank and FleetLink picks one.\u{00A0} Use letters, numbers, dots, dashes, or underscores (4 to 64 characters).\u{00A0} Account owners may use a shorter name.")
                        }

                        if creationMode == .redirect {
                            Section("Web Address") {
                                TextField("https://example.com", text: $targetURL)
                                    .keyboardType(.URL)
                                    .autocorrectionDisabled()
                                    .textInputAutocapitalization(.never)
                                    .accessibilityLabel("Web address to open")
                            }
                        } else if creationMode == .note {
                            Section("File Name") {
                                TextField("notes.md", text: $textFileName)
                                    .autocorrectionDisabled()
                                    .textInputAutocapitalization(.never)
                            }
                            Section("Note") {
                                TextEditor(text: $textContent)
                                    .frame(minHeight: 160)
                                    .font(.system(.body, design: .monospaced))
                                    .accessibilityLabel("Note Text")
                            }
                        } else {
                            Section("Files") {
                                PhotosPicker(selection: $photoItems, maxSelectionCount: 20, matching: .images) {
                                    Label("Choose Photos", systemImage: "photo.on.rectangle")
                                }
                                .disabled(isLoadingPhotos)
                                if isLoadingPhotos {
                                    ProgressView("Importing Photos…")
                                }
                                Button {
                                    showFileImporter = true
                                } label: {
                                    Label("Choose Files", systemImage: "folder")
                                }
                                if pendingFiles.isEmpty {
                                    Text("Choose one or more files or photos to share.")
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                } else {
                                    ForEach(pendingFiles) { file in
                                        HStack {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(file.name)
                                                Text(ByteCountFormatter.string(fromByteCount: Int64(file.data.count), countStyle: .file))
                                                    .font(.caption)
                                                    .foregroundColor(.secondary)
                                            }
                                            .accessibilityElement(children: .combine)
                                            Spacer()
                                            Button(role: .destructive) {
                                                pendingFiles.removeAll { $0.id == file.id }
                                            } label: {
                                                Image(systemName: "xmark.circle.fill")
                                                    .foregroundColor(.secondary)
                                                    .frame(minWidth: 44, minHeight: 44)
                                                    .contentShape(Rectangle())
                                            }
                                            .buttonStyle(.plain)
                                            .accessibilityLabel("Remove \(file.name)")
                                        }
                                    }
                                }
                            }
                        }

                        Section("Preview") {
                            TextField("Preview title (optional)", text: $titleText)
                                .autocorrectionDisabled()
                            TextField("Description (optional)", text: $descriptionText)
                                .autocorrectionDisabled()
                            if creationMode != .redirect {
                                PhotosPicker(selection: $previewItem, matching: .images) {
                                    Label(previewFile == nil ? "Preview picture (optional)" : "Preview: \(previewFile?.name ?? "image")", systemImage: "photo")
                                }
                                .disabled(isLoadingPreview)
                                if isLoadingPreview {
                                    ProgressView("Importing Preview…")
                                }
                                if previewFile != nil {
                                    Button("Remove Preview Picture", role: .destructive) {
                                        previewFile = nil
                                        previewItem = nil
                                    }
                                }
                            }
                        }

                        Section {
                            Picker("Share With", selection: $destination) {
                                Text("Default").tag("default")
                                Text("Personal").tag("personal")
                                Text("Team").tag("team")
                            }
                            if isTeam {
                                if portalManager.teams.isEmpty {
                                    Text("No teams available.\u{00A0} Create or join a team on the web dashboard.")
                                        .font(.caption)
                                        .foregroundColor(.secondary)
                                } else {
                                    Picker("Team", selection: $selectedTeamId) {
                                        ForEach(portalManager.teams) { team in
                                            Text(team.name).tag(team.id)
                                        }
                                    }
                                    Picker("Team Permissions", selection: $teamAccess) {
                                        Text("Can edit").tag("edit")
                                        Text("View only").tag("view")
                                    }
                                }
                            }
                        } header: {
                            Text("Destination")
                        } footer: {
                            Text("Default uses your account's default destination.\u{00A0} Personal stays private to you and your fleet agents.\u{00A0} Team shows it to everyone on the team.")
                                .font(.caption)
                        }

                        Section {
                            Picker("Expiration", selection: $selectedTTLSeconds) {
                                ForEach((creationMode == .redirect ? redirectTTLs : uploadTTLs).filter { $0.seconds > 0 || session.user?.isAdmin == true }) { opt in
                                    Text(opt.label).tag(opt.seconds)
                                }
                            }

                            SecureField("Password (optional)", text: $password)
                                .accessibilityHint("Leave blank if anyone with the link may open it.")
                                .autocorrectionDisabled()
                                .textInputAutocapitalization(.never)

                            Picker("Domain", selection: $selectedDomain) {
                                Text("fleetlink.online").tag("fleetlink.online")
                                Text("fleetlink.app").tag("fleetlink.app")
                            }
                        } header: {
                            Text("Options")
                        } footer: {
                            Text("Account owners can choose Until You Delete It.")
                                .font(.caption)
                        }

                        Section {
                            Button {
                                submit()
                            } label: {
                                HStack {
                                    Spacer()
                                    if isSubmitting {
                                        ProgressView()
                                            .padding(.trailing, 4)
                                    }
                                    Text(buttonTitle)
                                        .bold()
                                    Spacer()
                                }
                            }
                            .disabled(isSubmitting || !isFormValid || activeToken.isEmpty || isLoadingPhotos || isLoadingPreview)
                        }
                    }
                }
                .disabled(isSubmitting)
            }
            .navigationTitle(createdURLString == nil ? "New Link" : "Link Ready")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(createdURLString == nil ? "Cancel" : "Done") {
                        onClose()
                    }
                    .disabled(isSubmitting)
                }
            }
            .onAppear {
                #if FLEETLINK_VISUAL_FIXTURE
                let fixture = ProcessInfo.processInfo.environment["FLEETLINK_FIXTURE"] ?? ""
                if fixture == "create-note" {
                    creationMode = .note
                    textContent = "# Notes\n\nShared from FleetLink."
                }
                if fixture == "create-files" { creationMode = .files }
                if fixture == "create-success" { createdURLString = "https://fleetlink.online/trip-notes" }
                #endif
                if let host = URL(string: serverHost)?.host {
                    selectedDomain = host
                }
            }
            .task {
                await portalManager.fetchTeams(host: serverHost, token: activeToken)
                if selectedTeamId.isEmpty { selectedTeamId = portalManager.teams.first?.id ?? "" }
            }
            .onChange(of: selectedDomain) { _, newValue in
                let next = "https://\(newValue)"
                if serverHost != next { serverHost = next }
            }
            .onChange(of: photoItems) { _, items in
                guard !items.isEmpty else { return }
                isLoadingPhotos = true
                importError = nil
                Task {
                    var imported: [PendingFile] = []
                    for item in items {
                        if let file = await pendingFile(from: item, prefix: "photo") {
                            imported.append(file)
                        }
                    }
                    pendingFiles.append(contentsOf: imported)
                    if imported.count != items.count {
                        importError = "Some photos could not be imported.\u{00A0} Choose them again to retry."
                    }
                    photoItems = []
                    isLoadingPhotos = false
                }
            }
            .onChange(of: previewItem) { _, item in
                guard let item else { return }
                isLoadingPreview = true
                importError = nil
                Task {
                    if let file = await pendingFile(from: item, prefix: "preview") {
                        previewFile = file
                    } else {
                        importError = "The preview could not be imported.\u{00A0} Choose a picture to try again."
                    }
                    previewItem = nil
                    isLoadingPreview = false
                }
            }
            .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
                importError = nil
                switch result {
                case .success(let urls):
                    var skippedFiles = false
                    for url in urls {
                        let scoped = url.startAccessingSecurityScopedResource()
                        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                        guard let data = try? Data(contentsOf: url) else {
                            skippedFiles = true
                            continue
                        }
                        pendingFiles.append(PendingFile(name: url.lastPathComponent, data: data, mime: mimeType(for: url.lastPathComponent, data: data)))
                    }
                    if skippedFiles {
                        importError = "Some files could not be read.\u{00A0} Choose them again to retry."
                    }
                case .failure(let error):
                    guard (error as NSError).code != NSUserCancelledError else { return }
                    importError = "Files could not be imported.\u{00A0} Choose Files to try again."
                }
            }
        }
    }

    private var normalizedSlug: String {
        customSlug.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
    }

    private var slugPreview: String {
        normalizedSlug.isEmpty ? "<automatic-slug>" : normalizedSlug
    }

    private var buttonTitle: String {
        switch creationMode {
        case .redirect: return "Create Short Link"
        case .note: return "Share File"
        case .files: return "Share Files"
        }
    }

    private var isFormValid: Bool {
        // Team chosen but no team picked (e.g. teams failed to load): don't silently send a personal share.
        guard !isTeam || !selectedTeamId.isEmpty else { return false }
        switch creationMode {
        case .redirect:
            return !targetURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .note:
            return !textContent.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .files:
            return !pendingFiles.isEmpty
        }
    }

    private func submit() {
        guard !isSubmitting, createdURLString == nil, isFormValid, !activeToken.isEmpty, !isLoadingPhotos, !isLoadingPreview else { return }
        isSubmitting = true
        errorMessage = nil
        createdURLString = nil

        let slugToUse = normalizedSlug.isEmpty ? nil : normalizedSlug
        let passToUse = password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : password.trimmingCharacters(in: .whitespacesAndNewlines)
        let titleToUse = titleText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : titleText.trimmingCharacters(in: .whitespacesAndNewlines)
        let descriptionToUse = descriptionText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : descriptionText.trimmingCharacters(in: .whitespacesAndNewlines)
        let host = "https://\(selectedDomain)"
        let teamToUse: String? = (isTeam && !selectedTeamId.isEmpty) ? selectedTeamId : nil
        let accessToUse: String? = teamToUse == nil ? nil : teamAccess

        Task {
            let result: Result<String, PortalError>
            switch creationMode {
            case .redirect:
                result = await portalManager.createRedirect(
                    targetUrl: targetURL.trimmingCharacters(in: .whitespacesAndNewlines),
                    customSlug: slugToUse,
                    ttlSeconds: selectedTTLSeconds,
                    password: passToUse,
                    title: titleToUse,
                    description: descriptionToUse,
                    teamId: teamToUse,
                    teamAccess: accessToUse,
                    personal: destination == "personal",
                    domain: selectedDomain,
                    host: host,
                    token: activeToken
                )
            case .note:
                let name = textFileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "notes.md" : textFileName.trimmingCharacters(in: .whitespacesAndNewlines)
                guard let data = textContent.data(using: .utf8) else {
                    errorMessage = "That text could not be saved.\u{00A0} Try again."
                    isSubmitting = false
                    return
                }
                result = await portalManager.createUpload(
                    files: [UploadPart(fileName: name, content: data, mimeType: mimeType(for: name, data: data))],
                    customSlug: slugToUse,
                    ttlSeconds: selectedTTLSeconds,
                    password: passToUse,
                    title: titleToUse,
                    description: descriptionToUse,
                    preview: previewFile?.part,
                    teamId: teamToUse,
                    teamAccess: accessToUse,
                    personal: destination == "personal",
                    domain: selectedDomain,
                    host: host,
                    token: activeToken
                )
            case .files:
                result = await portalManager.createUpload(
                    files: pendingFiles.map(\.part),
                    customSlug: slugToUse,
                    ttlSeconds: selectedTTLSeconds,
                    password: passToUse,
                    title: titleToUse,
                    description: descriptionToUse,
                    preview: previewFile?.part,
                    teamId: teamToUse,
                    teamAccess: accessToUse,
                    personal: destination == "personal",
                    domain: selectedDomain,
                    host: host,
                    token: activeToken
                )
            }

            switch result {
            case .success(let url):
                createdURLString = url
                if creationMode == .redirect { targetURL = "" }
                if creationMode == .files { pendingFiles = [] }
                customSlug = ""
                password = ""
            case .failure(let err):
                errorMessage = FleetLinkCopy.explain(err.localizedDescription)
            }
            isSubmitting = false
        }
    }

    private func pendingFile(from item: PhotosPickerItem, prefix: String) async -> PendingFile? {
        guard let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty else { return nil }
        let sniffed = sniff(data)
        let name = "\(prefix)-\(UUID().uuidString.prefix(6)).\(sniffed.ext)"
        return PendingFile(name: name, data: data, mime: sniffed.mime)
    }

    private func sniff(_ data: Data) -> (mime: String, ext: String) {
        if data.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return ("image/png", "png") }
        if data.starts(with: [0xFF, 0xD8, 0xFF]) { return ("image/jpeg", "jpg") }
        if data.starts(with: [0x47, 0x49, 0x46]) { return ("image/gif", "gif") }
        if data.count > 12, String(data: data.prefix(4), encoding: .ascii) == "RIFF" {
            return ("image/webp", "webp")
        }
        return ("application/octet-stream", "bin")
    }

    private func mimeType(for fileName: String, data: Data) -> String {
        let lower = fileName.lowercased()
        if lower.hasSuffix(".md") || lower.hasSuffix(".markdown") { return "text/markdown" }
        if lower.hasSuffix(".txt") || lower.hasSuffix(".log") { return "text/plain" }
        if lower.hasSuffix(".json") { return "application/json" }
        if lower.hasSuffix(".html") || lower.hasSuffix(".htm") { return "text/html" }
        if lower.hasSuffix(".pdf") { return "application/pdf" }
        if lower.hasSuffix(".png") { return "image/png" }
        if lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg") { return "image/jpeg" }
        if lower.hasSuffix(".gif") { return "image/gif" }
        if lower.hasSuffix(".webp") { return "image/webp" }
        let sniffed = sniff(data)
        return sniffed.mime == "application/octet-stream" ? "application/octet-stream" : sniffed.mime
    }
}
