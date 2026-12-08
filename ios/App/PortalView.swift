import SwiftUI
import UniformTypeIdentifiers

public struct PortalView: View {
    @ObservedObject var portalManager: PortalManager
    var onSelectArtifact: (URL) -> Void
    private var tokenProvider: (() -> String)?
    private var onOpenSettings: (() -> Void)?
    private var onCreateLink: (() -> Void)?

    @EnvironmentObject private var session: SessionManager
    @AppStorage("fleetlink_server_host") private var serverHost: String = "https://fleetlink.online"

    @State private var searchText: String = ""
    @State private var filterMode: ShareFilter = .all
    @State private var shareToDelete: PortalShare? = nil
    @State private var showDeleteConfirmation: Bool = false
    @State private var isRenewing: [String: Bool] = [:]
    @State private var copiedSlug: String? = nil
    @State private var sortMode: ShareSort = .newest
    @State private var shareToRename: PortalShare? = nil
    @State private var renameSlugInput: String = ""
    @State private var showRenameAlert: Bool = false
    @State private var shareToExtend: PortalShare? = nil
    @State private var showExtendDialog: Bool = false
    @State private var shareToManage: PortalShare? = nil

    enum ShareFilter: String, CaseIterable, Identifiable {
        case all = "All"
        case redirects = "Short Links"
        case files = "Files"
        case expiring = "Expiring Soon"
        case locked = "Locked"

        var id: String { rawValue }
    }

    enum ShareSort: String, CaseIterable, Identifiable {
        case newest = "Newest"
        case expiring = "Expiring First"
        case name = "Name"
        case largest = "Largest"

        var id: String { rawValue }
    }

    public init(
        portalManager: PortalManager,
        tokenProvider: (() -> String)? = nil,
        onOpenSettings: (() -> Void)? = nil,
        onCreateLink: (() -> Void)? = nil,
        onSelectArtifact: @escaping (URL) -> Void
    ) {
        self.portalManager = portalManager
        self.tokenProvider = tokenProvider
        self.onOpenSettings = onOpenSettings
        self.onCreateLink = onCreateLink
        self.onSelectArtifact = onSelectArtifact
    }

    private var activeToken: String { tokenProvider?() ?? session.apiToken }

    private var searchQuery: String { searchText.trimmingCharacters(in: .whitespacesAndNewlines) }

    var filteredShares: [PortalShare] {
        let query = searchQuery
        let rows = portalManager.shares.filter { share in
            let matchesSearch = query.isEmpty ||
                [share.slug, share.title, share.url, share.target_url, share.team_name, share.owner_name]
                    .contains { $0?.localizedCaseInsensitiveContains(query) == true }

            guard matchesSearch else { return false }

            switch filterMode {
            case .all:
                return true
            case .redirects:
                return share.isRedirect
            case .files:
                return !share.isRedirect
            case .expiring:
                return share.isExpiringSoon
            case .locked:
                return share.password_protected
            }
        }
        switch sortMode {
        case .newest:
            return rows.sorted { ($0.createdDate ?? .distantPast) > ($1.createdDate ?? .distantPast) }
        case .expiring:
            return rows.sorted { ($0.expiresDate ?? .distantFuture) < ($1.expiresDate ?? .distantFuture) }
        case .name:
            return rows.sorted { $0.slug.localizedCaseInsensitiveCompare($1.slug) == .orderedAscending }
        case .largest:
            return rows.sorted { $0.bytes > $1.bytes }
        }
    }

    public var body: some View {
        NavigationStack {
            portalList
                .toolbar { toolbarContent }
            .confirmationDialog("Delete this link?", isPresented: $showDeleteConfirmation,
                                titleVisibility: .visible, presenting: shareToDelete) { share in
                deleteActions(share)
            } message: { share in
                Text("Delete \(share.slug)?\u{00A0} This cannot be undone.")
            }
            .alert("Rename Link", isPresented: $showRenameAlert) {
                renameAlertContent
            } message: {
                Text("Enter a new link name.\u{00A0} Links that use the old name will stop working.")
            }
            .confirmationDialog("Extend Expiration", isPresented: $showExtendDialog,
                                titleVisibility: .visible, presenting: shareToExtend) { share in
                extendActions(share)
            } message: { _ in
                Text("Choose a duration from today.")
            }
            .sheet(item: $shareToManage) { share in
                ShareManageSheet(
                    share: share,
                    portalManager: portalManager,
                    serverHost: serverHost,
                    token: activeToken,
                    onDismiss: { shareToManage = nil }
                )
            }
            .task {
                if portalManager.shares.isEmpty {
                    await portalManager.fetchShares(host: serverHost, token: activeToken)
                }
                await portalManager.fetchTeams(host: serverHost, token: activeToken)
            }
            .onChange(of: portalManager.scope) { _, _ in
                Task { await portalManager.fetchShares(host: serverHost, token: activeToken) }
            }
            .onChange(of: session.user) { _, _ in
                Task { await portalManager.fetchShares(host: serverHost, token: activeToken) }
            }
        }
    }

    @ViewBuilder private func deleteActions(_ share: PortalShare) -> some View {
        Button("Delete Link", role: .destructive) {
            Task { _ = await portalManager.deleteShare(slug: share.slug, host: serverHost, token: activeToken) }
        }
        Button("Cancel", role: .cancel) {}
    }
    @ViewBuilder private func extendActions(_ share: PortalShare) -> some View {
        ForEach(["3", "7", "30", "90", "180"], id: \.self) { days in
            Button("Extend by \(days) days") { extendShare(share, days: days) }
        }
        Button("Cancel", role: .cancel) {}
    }

    private var portalList: some View {
        List {
            if session.isCheckingSession && activeToken.isEmpty {
                ProgressView("Checking Sign-In…")
            } else if activeToken.isEmpty {
                ContentUnavailableView {
                    Label("Sign In to See Your Links", systemImage: "person.crop.circle")
                } description: {
                    Text("Use a passkey in Settings to access your personal and team links.")
                } actions: {
                    if let onOpenSettings {
                        Button("Open Settings", action: onOpenSettings)
                            .buttonStyle(.borderedProminent)
                    }
                }
            } else {
                errorMessageBanner
                Section {
                    Picker("Show Links From", selection: $portalManager.scope) {
                        ForEach(PortalShareScope.allCases) { scope in
                            Text(scope.title).tag(scope)
                        }
                    }
                    .accessibilityIdentifier("links.scope")
                    Picker("Filter", selection: $filterMode) {
                        ForEach(ShareFilter.allCases) { filter in
                            Text(filter.rawValue).tag(filter)
                        }
                    }
                }
                if !portalManager.shares.isEmpty {
                    analyticsSection
                }
                sharesListSection
            }
        }
        .searchable(text: $searchText, prompt: "Search Links")
        .refreshable { await refreshLinks() }
        .navigationTitle("Links")
    }

    private func refreshLinks() async {
        await portalManager.fetchShares(host: serverHost, token: activeToken)
    }

    @ViewBuilder
    private var errorMessageBanner: some View {
        if let message = portalManager.errorMessage, !message.isEmpty {
            Section {
                Label {
                    Text(message)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                Button("Try Again", systemImage: "arrow.clockwise") {
                    Task { await refreshLinks() }
                }
            }
        }
    }

    @ViewBuilder
    private var analyticsSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text(analyticsSummaryLine)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("links.summary")

                if portalManager.analytics.expiringSoonCount > 0 {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.clock.fill")
                            .foregroundColor(.orange)
                            .accessibilityHidden(true)
                        Text("\(portalManager.analytics.expiringSoonCount) \(portalManager.analytics.expiringSoonCount == 1 ? "link expires" : "links expire") within 24 hours")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }
            }
        }
    }

    private var analyticsSummaryLine: String {
        let a = portalManager.analytics
        return "\(a.totalShares) \(a.totalShares == 1 ? "link" : "links") · \(a.formattedTotalBytes) · \(a.totalRedirects) short · \(a.totalFileShares) \(a.totalFileShares == 1 ? "file" : "files")"
    }

    @ViewBuilder
    private var sharesListSection: some View {
        let rows = filteredShares
        Section {
            if portalManager.isLoading && portalManager.shares.isEmpty {
                ProgressView("Loading Links…")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical)
            } else if rows.isEmpty && portalManager.errorMessage == nil {
                emptyLinks
            } else {
                ForEach(rows) { (share: PortalShare) in
                    ShareRowView(
                        share: share,
                        copiedSlug: copiedSlug,
                        isRenewing: isRenewing[share.slug] ?? false,
                        onCopy: { copyShareLink(share) },
                        onView: {
                            if let url = URL(string: share.url) {
                                onSelectArtifact(url)
                            }
                        },
                        onRenew: { renewShare(share) },
                        onRename: {
                            shareToRename = share
                            renameSlugInput = share.slug
                            showRenameAlert = true
                        },
                        onExtend: {
                            shareToExtend = share
                            showExtendDialog = true
                        },
                        onManageAccess: {
                            shareToManage = share
                        },
                        onDelete: {
                            shareToDelete = share
                            showDeleteConfirmation = true
                        }
                    )
                }
            }
        } header: {
            HStack {
                Text("Links (\(rows.count))")
                Spacer()
                if portalManager.isLoading {
                    ProgressView()
                        .scaleEffect(0.8)
                }
            }
        }
    }

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .navigationBarTrailing) {
            Menu {
                Picker("Sort", selection: $sortMode) {
                    ForEach(ShareSort.allCases) { mode in
                        Text(mode.rawValue).tag(mode)
                    }
                }
            } label: {
                HStack(spacing: 4) {
                    Text("Sort")
                    Image(systemName: "arrow.up.arrow.down")
                }
                .fixedSize()
            }
            .accessibilityLabel("Sort links")
            .accessibilityValue(sortMode.rawValue)
            .accessibilityIdentifier("links.sort")
        }
        ToolbarItem(placement: .navigationBarTrailing) {
            Button {
                Task {
                    await portalManager.fetchShares(host: serverHost, token: activeToken)
                }
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .accessibilityLabel("Refresh links")
        }
    }

    @ViewBuilder
    private var renameAlertContent: some View {
        TextField("New name", text: $renameSlugInput)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled(true)
        Button("Rename") {
            if let share = shareToRename, !renameSlugInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let target = renameSlugInput.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                Task {
                    _ = await portalManager.renameShare(slug: share.slug, newSlug: target, host: serverHost, token: activeToken)
                }
            }
        }
        Button("Cancel", role: .cancel) {}
    }

    private func copyShareLink(_ share: PortalShare) {
        UIPasteboard.general.string = share.url
        copiedSlug = share.slug
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if copiedSlug == share.slug {
                copiedSlug = nil
            }
        }
    }

    private var emptyLinks: some View {
        ContentUnavailableView {
            if !searchQuery.isEmpty || filterMode != .all {
                Label("No Matching Links", systemImage: "magnifyingglass")
            } else {
                Label("No Links Yet", systemImage: "link")
            }
        } description: {
            if !searchQuery.isEmpty || filterMode != .all {
                Text("Try a different search or clear your filters.")
            } else {
                switch portalManager.scope {
                case .mine:
                    Text("Share a file or create a short link to a web address.")
                case .teams:
                    Text("Links shared with your teams appear here.")
                case .bots:
                    Text("Links from the bots you manage appear here.")
                }
            }
        } actions: {
            if !searchQuery.isEmpty || filterMode != .all {
                Button("Clear Search and Filters") {
                    searchText = ""
                    filterMode = .all
                }
                .buttonStyle(.bordered)
            } else if portalManager.scope == .mine, let onCreateLink {
                Button("New Link", action: onCreateLink)
                    .buttonStyle(.borderedProminent)
            }
        }
        .listRowSeparator(.hidden)
    }

    private func renewShare(_ share: PortalShare) {
        isRenewing[share.slug] = true
        Task {
            _ = await portalManager.renewShare(slug: share.slug, host: serverHost, token: activeToken)
            isRenewing[share.slug] = false
        }
    }

    private func extendShare(_ share: PortalShare, days: String) {
        isRenewing[share.slug] = true
        Task {
            _ = await portalManager.extendShare(slug: share.slug, days: days, host: serverHost, token: activeToken)
            isRenewing[share.slug] = false
        }
    }
}

private struct ShareRowView: View {
    let share: PortalShare
    let copiedSlug: String?
    let isRenewing: Bool
    let onCopy: () -> Void
    let onView: () -> Void
    let onRenew: () -> Void
    let onRename: () -> Void
    let onExtend: () -> Void
    let onManageAccess: () -> Void
    let onDelete: () -> Void

    private var canEdit: Bool { share.can_manage == true || share.can_edit == true }
    private var isCopied: Bool { copiedSlug == share.slug }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(share.title.flatMap { $0.isEmpty ? nil : $0 } ?? share.slug)
                .font(.headline)
            if let title = share.title, !title.isEmpty, title != share.slug {
                Text(share.slug)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { linkMetadata }
                    .fixedSize(horizontal: true, vertical: false)
                VStack(alignment: .leading, spacing: 4) { linkMetadata }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)

            if let created = share.createdDate {
                Text("Created \(created.formatted(date: .abbreviated, time: .shortened))")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    rowActions
                    expirationAndDelete
                }
                .fixedSize(horizontal: true, vertical: false)

                VStack(alignment: .leading, spacing: 4) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { rowActions }
                            .fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) { rowActions }
                    }
                    expirationAndDelete
                }
            }
        }
        .padding(.vertical, 4)
        .contextMenu {
            Button(action: onCopy) { Label("Copy Link", systemImage: "doc.on.doc") }
            Button(action: onView) { Label("View", systemImage: "arrow.up.right.square") }
            if share.can_edit == true || share.can_manage == true {
                Divider()
                Button(action: onExtend) { Label("Extend Expiry…", systemImage: "clock.arrow.circlepath") }
            }
            if share.can_manage == true {
                Button(action: onRename) { Label("Rename", systemImage: "pencil") }
                Button(action: onManageAccess) { Label("Share & Access…", systemImage: "person.2") }
                Divider()
                Button(role: .destructive, action: onDelete) { Label("Delete Early", systemImage: "trash") }
            }
        }
    }

    @ViewBuilder
    private var linkMetadata: some View {
        metadataBadge(share.isRedirect ? "Short link" : "\(share.files) file\(share.files == 1 ? "" : "s")")
        if share.password_protected {
            Image(systemName: "lock.fill")
                .accessibilityLabel("Password Protected")
        }
        if let team = share.team_name, !team.isEmpty {
            metadataBadge(team + (share.team_access == "edit" ? " · Can edit" : " · View only"))
        } else if share.is_team != true {
            metadataBadge("Personal")
        }
        if let target = share.target_url {
            Text(target)
                .lineLimit(2)
        } else if !share.isRedirect {
            Text(share.formattedBytes)
        }
        if let owner = share.owner_name, !owner.isEmpty {
            Label(owner, systemImage: "person")
        }
    }

    private func metadataBadge(_ label: String) -> some View {
        Text(label)
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color(UIColor.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 6))
    }

    private var expirationAndDelete: some View {
        HStack(spacing: 4) {
            VStack(alignment: .leading, spacing: 3) {
                if let expires = share.expiresDate {
                    let date = expires.formatted(date: .abbreviated, time: .shortened)
                    Label(expires <= Date() ? "Expired \(date)" : "Expires \(date)", systemImage: "clock")
                    if share.isExpiringSoon {
                        Text("Expires in \(share.timeRemainingString)")
                    }
                } else {
                    Label(share.timeRemainingString, systemImage: "clock")
                }
                if let renewals = share.renewals_used, renewals > 0 {
                    Text("\(renewals) renewal\(renewals == 1 ? "" : "s")")
                }
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .accessibilityElement(children: .combine)

            if share.can_manage == true {
                Button(role: .destructive, action: onDelete) {
                    Image(systemName: "trash")
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.red)
                .accessibilityLabel("Delete \(share.slug)")
            }
        }
    }

    @ViewBuilder
    private var rowActions: some View {
        Button(action: onCopy) {
            Label(isCopied ? "Copied" : "Copy", systemImage: isCopied ? "checkmark" : "doc.on.doc")
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .accessibilityLabel(isCopied ? "Copied Link for \(share.slug)" : "Copy Link for \(share.slug)")

        Button(action: onView) {
            Label("View", systemImage: "arrow.up.right.square")
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(.tint)
        .accessibilityLabel("View \(share.slug)")

        if canEdit {
            Menu {
                if share.can_manage == true {
                    Button("Rename", systemImage: "pencil", action: onRename)
                }
                Button("Extend Expiry…", systemImage: "clock.arrow.circlepath", action: onExtend)
                Button("Quick Renew (Default)", systemImage: "arrow.triangle.2.circlepath", action: onRenew)
                if share.can_manage == true {
                    Button("Share & Access…", systemImage: "person.2", action: onManageAccess)
                    Divider()
                    Button("Delete Link", systemImage: "trash", role: .destructive, action: onDelete)
                }
            } label: {
                if isRenewing {
                    ProgressView()
                        .frame(minWidth: 44, minHeight: 44)
                } else {
                    Label("More", systemImage: "ellipsis")
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
            }
            .buttonStyle(.plain)
            .foregroundStyle(.tint)
            .disabled(isRenewing)
            .accessibilityLabel(isRenewing ? "Updating \(share.slug)" : "More options for \(share.slug)")
        }
    }

}

private struct ShareManageSheet: View {
    let share: PortalShare
    @ObservedObject var portalManager: PortalManager
    let serverHost: String
    let token: String
    let onDismiss: () -> Void

    @State private var title: String
    @State private var description: String
    @State private var destination: String
    @State private var isTeam: Bool
    @State private var selectedTeamId: String
    @State private var teamAccess: String
    @State private var passwordProtected: Bool
    @State private var passwordInput: String = ""
    @State private var isSaving: Bool = false
    @State private var saveTask: Task<Void, Never>? = nil
    @State private var errorMessage: String? = nil

    init(share: PortalShare, portalManager: PortalManager, serverHost: String, token: String, onDismiss: @escaping () -> Void) {
        self.share = share
        self.portalManager = portalManager
        self.serverHost = serverHost
        self.token = token
        self.onDismiss = onDismiss
        _title = State(initialValue: share.title ?? "")
        _description = State(initialValue: share.description ?? "")
        _destination = State(initialValue: share.target_url ?? "")
        _isTeam = State(initialValue: share.is_team ?? false)
        _selectedTeamId = State(initialValue: share.team_id ?? (portalManager.teams.first?.id ?? ""))
        _teamAccess = State(initialValue: share.team_access ?? "edit")
        _passwordProtected = State(initialValue: share.password_protected)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error = errorMessage {
                    Section {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundColor(.red)
                    }
                }

                Section("Access & Sharing") {
                    Picker("Destination", selection: $isTeam) {
                        Text("Personal").tag(false)
                        Text("Team").tag(true)
                    }
                    .pickerStyle(.segmented)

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
                    } else {
                        Text("Personal shares stay private to you and your fleet agents.")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }

                Section("Protection") {
                    Toggle("Password Protected", isOn: $passwordProtected)
                    if passwordProtected {
                        SecureField(share.password_protected ? "New password (leave blank to keep)" : "Set a password", text: $passwordInput)
                    }
                }

                if share.isRedirect {
                    Section("Destination") {
                        TextField("https://example.com/page", text: $destination)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Text("Where this short link sends people.")
                            .font(.caption)
                            .foregroundColor(.secondary)
                    }
                }

                if share.isFilesShare {
                    ShareFilesSection(share: share, portalManager: portalManager, serverHost: serverHost, token: token)
                }

                Section("Details") {
                    TextField("Title", text: $title)
                    TextField("Description", text: $description)
                }

            }
            .navigationTitle("Manage \(share.slug)")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(isSaving)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Discard") {
                        saveTask?.cancel()
                        saveTask = nil
                        onDismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isSaving {
                        ProgressView()
                    } else {
                        Button("Save", action: saveChanges)
                            .bold()
                    }
                }
            }
        }
    }

    private func saveChanges() {
        guard !isSaving else { return }
        isSaving = true
        errorMessage = nil
        saveTask = Task {
            let teamId = isTeam ? selectedTeamId : nil
            let clearPassword = share.password_protected && !passwordProtected
            let newPassword = passwordProtected && !passwordInput.isEmpty ? passwordInput : nil
            let trimmedDestination = destination.trimmingCharacters(in: .whitespacesAndNewlines)
            let newDestination = share.isRedirect && !trimmedDestination.isEmpty && trimmedDestination != (share.target_url ?? "") ? trimmedDestination : nil
            let ok = await portalManager.updateShareAccess(
                slug: share.slug,
                teamId: teamId,
                teamAccess: teamAccess,
                password: newPassword,
                clearPassword: clearPassword,
                title: title.isEmpty ? nil : title,
                description: description.isEmpty ? nil : description,
                url: newDestination,
                host: serverHost,
                token: token
            )
            // Discard cancels this task and closes the sheet itself;  a cancelled save must not
            // dismiss again or show a failure for the request it abandoned.
            guard !Task.isCancelled else { return }
            isSaving = false
            if ok {
                onDismiss()
            } else {
                errorMessage = portalManager.errorMessage ?? "Could not update settings.\u{00A0} Try again."
            }
        }
    }
}

/// Files in an existing file share:  list, remove, and add via the share-files API.
private struct ShareFilesSection: View {
    let share: PortalShare
    @ObservedObject var portalManager: PortalManager
    let serverHost: String
    let token: String

    @State private var shareFiles: [PortalShareFile] = []
    @State private var loadFailed: Bool = false
    @State private var isLoading: Bool = true
    @State private var showFilePicker: Bool = false
    @State private var busyPaths: Set<String> = []
    @State private var isAdding = false
    @State private var errorText: String? = nil

    var body: some View {
        Section("Files") {
            if let error = errorText {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundColor(.red)
            }
            if isLoading {
                HStack {
                    ProgressView()
                    Text("Loading files\u{2026}")
                        .foregroundColor(.secondary)
                }
            } else if loadFailed {
                Label("Could not load the file list.\u{00A0} Close and reopen to try again.", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundColor(.red)
            } else if shareFiles.isEmpty {
                Text("No files in this share yet.")
                    .font(.caption)
                    .foregroundColor(.secondary)
            } else {
                ForEach(shareFiles) { file in
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.fileName)
                                .font(.subheadline)
                                .lineLimit(1)
                            Text(file.formattedSize)
                                .font(.caption)
                                .foregroundColor(.secondary)
                        }
                        Spacer()
                        if busyPaths.contains(file.path) {
                            ProgressView()
                        } else {
                            Button(role: .destructive) {
                                removeFile(file)
                            } label: {
                                Image(systemName: "trash")
                                    .font(.caption)
                                    .foregroundColor(.red)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Remove \(file.fileName)")
                            .disabled(isAdding || isLoading)
                        }
                    }
                }
            }
            Button {
                showFilePicker = true
            } label: {
                HStack {
                    if isAdding { ProgressView() }
                    Label(isAdding ? "Adding file..." : "Add File", systemImage: "plus")
                }
            }
            .disabled(isAdding || !busyPaths.isEmpty || isLoading)
        }
        .fileImporter(isPresented: $showFilePicker, allowedContentTypes: [.data], allowsMultipleSelection: false) { result in
            if case .success(let urls) = result, let picked = urls.first {
                addFile(picked)
            }
        }
        .task {
            #if FLEETLINK_VISUAL_FIXTURE
            let state = ProcessInfo.processInfo.environment["FLEETLINK_FIXTURE"] ?? "files"
            shareFiles = [
                PortalShareFile(path: "quarterly-report-with-a-long-file-name.pdf", size: 2_300_000, content_type: "application/pdf", url: nil),
                PortalShareFile(path: "notes/summary.md", size: 1234, content_type: "text/markdown", url: nil)
            ]
            isAdding = state == "uploading"
            loadFailed = state == "error"
            isLoading = false
            #else
            if let files = await portalManager.fetchShareFiles(slug: share.slug, host: serverHost, token: token) {
                shareFiles = files
                loadFailed = false
            } else {
                loadFailed = true
            }
            isLoading = false
            #endif
        }
    }

    private func removeFile(_ file: PortalShareFile) {
        guard !isAdding && !isLoading else { return }
        busyPaths.insert(file.path)
        errorText = nil
        Task {
            let ok = await portalManager.removeShareFile(slug: share.slug, path: file.path, host: serverHost, token: token)
            busyPaths.remove(file.path)
            if ok {
                shareFiles.removeAll { $0.path == file.path }
            } else {
                errorText = portalManager.errorMessage ?? "Could not remove the file.\u{00A0} Try again."
            }
        }
    }

    private func addFile(_ url: URL) {
        guard !isLoading && !isAdding && busyPaths.isEmpty else {
            errorText = "Wait for the current file operation to finish, then choose the file again."
            return
        }
        isAdding = true
        errorText = nil
        Task {
            let ok = await portalManager.addShareFile(slug: share.slug, fileURL: url, host: serverHost, token: token)
            defer { isAdding = false }
            if ok, let files = await portalManager.fetchShareFiles(slug: share.slug, host: serverHost, token: token) {
                shareFiles = files
                loadFailed = false
                errorText = nil
            } else if ok {
                loadFailed = true
                errorText = "File added, but the refreshed list could not be loaded. Close and reopen to try again."
            } else if !ok {
                errorText = portalManager.errorMessage ?? "Could not add the file.\u{00A0} Try again."
            }
        }
    }
}

#if FLEETLINK_VISUAL_FIXTURE
/// CI-only root: the actual management sheet with synthetic data, no account or network.
struct ShareManagementVisualFixture: View {
    @StateObject private var manager = PortalManager()
    private var isLink: Bool { ProcessInfo.processInfo.environment["FLEETLINK_FIXTURE"] == "redirect" }
    var body: some View {
        ShareManageSheet(
            share: PortalShare(slug: isLink ? "fixture-link" : "fixture-files", url: "https://example.invalid/fixture", mode: isLink ? "redirect" : "files", files: isLink ? 0 : 2, bytes: 2_301_234, password_protected: false, created_at: "2026-10-26T00:00:00Z", expires_at: "never", target_url: isLink ? "https://example.com/new-destination" : nil, title: "Visual fixture"),
            portalManager: manager, serverHost: "https://example.invalid", token: "", onDismiss: {}
        )
        .safeAreaInset(edge: .bottom) { Text("CI FIXTURE - NOT LIVE DATA").font(.caption).padding(4).frame(maxWidth: .infinity).background(Color.yellow) }
    }
}
#endif
