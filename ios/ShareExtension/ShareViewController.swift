import UIKit

/// Foreground-only, confirmed upload. The signed-in user's server permissions
/// decide destinations. No share is created while merely previewing input.
@MainActor
final class ShareViewController: UIViewController {
    private let status = UILabel()
    private let destination = UISegmentedControl(items: ["Personal", "Team"])
    private let teamButton = UIButton(type: .system)
    private let postButton = UIButton(type: .system)
    private let cancelButton = UIButton(type: .system)
    private var teams: [Team] = []
    private var teamID: String?
    private var selection: ShareIntake.Selection?
    private var staging: ShareStaging?
    private var preparation: Task<Void, Never>?
    private var uploading = false
    private var completed = false
    private var resultLink: String?
    private var credential: ShareSession.Credential?
    private struct Team: Decodable { let id: String; let name: String }
    private struct TeamList: Decodable { let teams: [Team] }
    private struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        preferredContentSize = CGSize(width: 420, height: 460)
        let title = UILabel()
        title.text = "Share with FleetLink"
        title.font = .preferredFont(forTextStyle: .title2)
        title.adjustsFontForContentSizeCategory = true
        title.numberOfLines = 0
        title.accessibilityTraits.insert(.header)
        status.font = .preferredFont(forTextStyle: .body)
        status.adjustsFontForContentSizeCategory = true
        status.numberOfLines = 0
        status.text = "Preparing Preview…"
        status.accessibilityIdentifier = "share.preview"
        destination.selectedSegmentIndex = 0
        destination.addTarget(self, action: #selector(destinationChanged), for: .valueChanged)
        teamButton.setTitle("Choose Team", for: .normal)
        teamButton.showsMenuAsPrimaryAction = true
        teamButton.isHidden = true
        postButton.setTitle("Create Link", for: .normal)
        postButton.isEnabled = false
        postButton.accessibilityIdentifier = "share.post"
        postButton.addTarget(self, action: #selector(post), for: .touchUpInside)
        cancelButton.setTitle("Cancel", for: .normal)
        cancelButton.addTarget(self, action: #selector(close), for: .touchUpInside)
        for button in [teamButton, postButton, cancelButton] {
            button.titleLabel?.font = .preferredFont(forTextStyle: .body)
            button.titleLabel?.adjustsFontForContentSizeCategory = true
            button.titleLabel?.numberOfLines = 0
            button.titleLabel?.textAlignment = .center
            let minimumHeight = button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
            minimumHeight.priority = .defaultHigh
            minimumHeight.isActive = true
        }
        let stack = UIStackView(arrangedSubviews: [title, status, destination, teamButton, postButton, cancelButton])
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        NSLayoutConstraint.activate([
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48)
        ])
        preparation = Task { await prepare() }
    }

    private func prepare() async {
        do {
            credential = ShareSession.read()
            guard credential != nil else {
                throw Failure("Missing credential: open FleetLink and sign in with a passkey, then share again.")
            }
            let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
            let staging = try ShareStaging()
            let selection = try await ShareIntake.load(items, staging: staging)
            try Task.checkCancellation()
            // Do not silently fall back to Personal on a failed team lookup.
            let data = try await request(path: "/api/teams")
            try Task.checkCancellation()
            teams = try JSONDecoder().decode(TeamList.self, from: data).teams
            destination.setEnabled(!teams.isEmpty, forSegmentAt: 1)
            teamButton.menu = UIMenu(children: teams.map { team in
                UIAction(title: team.name) { [weak self] _ in
                    self?.teamID = team.id
                    self?.teamButton.setTitle(team.name, for: .normal)
                    self?.updatePost()
                }
            })
            switch selection {
            case let .link(url):
                status.text = "Web address: \(url.absoluteString)\nNew link expires in 30 days.  Create a new Personal link, or choose Team."
            case let .files(parts):
                let total = parts.reduce(0) { $0 + $1.bytes }
                let size = ByteCountFormatter.string(fromByteCount: Int64(total), countStyle: .file)
                let count = parts.count == 1 ? "1 item" : "\(parts.count) items"
                status.text = "\(count), \(size).\n\(parts.map(\.name).joined(separator: ", "))\nNew upload expires in 3 days.  Create a new Personal link, or choose Team."
            }
            self.selection = selection
            self.staging = staging
            updatePost()
        } catch {
            guard !Task.isCancelled else { return }
            status.text = error.localizedDescription
        }
    }

    @objc private func destinationChanged() {
        teamButton.isHidden = destination.selectedSegmentIndex == 0
        updatePost()
    }
    private func updatePost() {
        postButton.isEnabled = resultLink != nil || selection != nil && !uploading && !completed && (destination.selectedSegmentIndex == 0 || teamID != nil)
    }
    @objc private func close() {
        guard !uploading else { return }
        preparation?.cancel()
        selection = nil
        staging = nil
        extensionContext?.completeRequest(returningItems: nil)
    }
    @objc private func post() {
        guard postButton.isEnabled else { return }
        if let resultLink {
            UIPasteboard.general.string = resultLink
            postButton.setTitle("Copied", for: .normal)
            UIAccessibility.post(notification: .announcement, argument: "Link Copied")
            return
        }
        guard let selection, let staging else { return }
        uploading = true
        cancelButton.isEnabled = false
        destination.isEnabled = false
        teamButton.isEnabled = false
        updatePost()
        status.text = "Creating your link…"
        Task {
            do {
                let selectedTeam = destination.selectedSegmentIndex == 1 ? teamID : nil
                let data: Data
                switch selection {
                case let .link(redirect):
                    var payload: [String: Any] = ["url": redirect.absoluteString, "days": "30", "source": "ios-share", "team_id": selectedTeam.map { $0 as Any } ?? NSNull()]
                    if selectedTeam != nil { payload["team_access"] = "view" }
                    data = try await request(path: "/api/links", method: "POST", body: JSONSerialization.data(withJSONObject: payload), type: "application/json")
                case let .files(parts):
                    let boundary = "FleetLink-\(UUID().uuidString)"
                    var fields = [("days", "3"), ("source", "ios-share")]
                    // An explicit personal flag bypasses the account's default team,
                    // but only for this new, user-confirmed share.
                    if let selectedTeam {
                        fields.append(("team_id", selectedTeam))
                        fields.append(("team_access", "view"))
                    } else {
                        fields.append(("personal", "true"))
                    }
                    let file = try staging.multipart(parts: parts, fields: fields, boundary: boundary)
                    data = try await request(path: "/api/shares", method: "POST", file: file, type: "multipart/form-data; boundary=\(boundary)")
                }
                guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let share = object["share"] as? [String: Any], let link = share["url"] as? String else {
                    throw Failure("The response could not be read. Check Links in FleetLink before trying again.")
                }
                completed = true
                resultLink = link
                postButton.setTitle("Copy Link", for: .normal)
                status.text = "Link ready:\n\(link)"
                cancelButton.setTitle("Done", for: .normal)
            } catch {
                // Unknown network outcomes must not encourage a duplicate upload.
                completed = true
                status.text = "\(error.localizedDescription)\nCheck Links in FleetLink before sharing again."
            }
            self.selection = nil
            self.staging = nil
            uploading = false
            cancelButton.isEnabled = true
            updatePost()
        }
    }
    private func request(path: String, method: String = "GET", body: Data? = nil, file: URL? = nil, type: String? = nil) async throws -> Data {
        guard let credential, ShareSession.read() == credential else {
            throw Failure("Your account or website changed. Open FleetLink, then share again.")
        }
        #if DEBUG && FLEETLINK_SHARE_FIXTURE
        if credential.token == "nonsecret-extension-qualification-fixture" {
            // No URLSession is reached for this qualification credential.
            if path == "/api/teams", method == "GET" {
                return Data(#"{"teams":[{"id":"fixture-team","name":"Fixture Team"}]}"#.utf8)
            }
            if ["/api/shares", "/api/links"].contains(path), method == "POST" {
                let size = try file?.resourceValues(forKeys: [.fileSizeKey]).fileSize
                guard (body?.count ?? size ?? 0) > 0 else { throw Failure("Empty fixture upload.") }
                return Data(#"{"share":{"url":"https://example.invalid/qualification-result"}}"#.utf8)
            }
            throw Failure("Unsupported qualification request. Nothing was sent.")
        }
        // An opted-in fixture build must never use a real account or network.
        throw Failure("Qualification build accepts only its synthetic credential. Nothing was sent.")
        #else
        var request = URLRequest(url: credential.origin.appending(path: path))
        request.httpMethod = method
        request.timeoutInterval = 90
        request.setValue("Bearer \(credential.token)", forHTTPHeaderField: "Authorization")
        request.setValue("ios", forHTTPHeaderField: "X-Fleet-Client")
        if let type { request.setValue(type, forHTTPHeaderField: "Content-Type") }
        request.httpBody = body
        let data: Data
        let response: URLResponse
        if let file {
            (data, response) = try await URLSession.shared.upload(for: request, fromFile: file)
        } else {
            (data, response) = try await URLSession.shared.data(for: request)
        }
        guard let http = response as? HTTPURLResponse else { throw Failure("No server response.") }
        guard (200...299).contains(http.statusCode) else {
            if http.statusCode == 401 {
                if ShareSession.read() == credential { ShareSession.save(nil) }
                throw Failure("Sign-in expired.  Open FleetLink and sign in again.")
            }
            throw Failure("FleetLink could not complete this request (\(http.statusCode)). Nothing else will be sent automatically.")
        }
        return data
        #endif
    }
}
