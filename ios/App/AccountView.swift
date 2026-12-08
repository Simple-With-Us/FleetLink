import SwiftUI

/// The account card.  Passkeys are the account login; every link the app
/// lists or makes belongs to this account.
struct AccountView: View {
    @ObservedObject var session: SessionManager
    @ObservedObject var passkeys: PasskeyCoordinator

    @State private var displayName = ""
    @State private var email = ""
    @State private var invite = ""

    private var isBusy: Bool { passkeys.isPresenting || session.isCheckingSession }

    var body: some View {
        Section("Account") {
            if let user = session.user {
                signedIn(user)
            } else {
                signedOut
            }

            if isBusy {
                ProgressView(session.isCheckingSession ? "Checking Sign-In…" : "Waiting for Passkey…")
            }
            if let error = session.lastError {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .accessibilityIdentifier("accountError")
            }
        }
    }

    @ViewBuilder
    private func signedIn(_ user: SessionUser) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(user.primaryLabel)
                .font(.headline)
                .accessibilityIdentifier("accountName")
            if user.isAdmin {
                Text("Admin")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            if let email = user.secondaryLabel {
                Text(email)
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .accessibilityIdentifier("accountEmail")
            }
            if let usage = session.usage {
                Text("\(usage.shares) live \(usage.shares == 1 ? "link" : "links"), \(ByteCountFormatter.string(fromByteCount: usage.bytes, countStyle: .file)) stored.")
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .accessibilityIdentifier("accountUsage")
            }
            Text("Signed in with a passkey.\u{00A0} This sign-in stays on this device.")
                .font(.caption)
                .foregroundColor(.secondary)
        }
        .padding(.vertical, 2)

        Button(role: .destructive) {
            Task { await session.signOut() }
        } label: {
            Text("Sign Out")
        }
        .disabled(isBusy)
        .accessibilityIdentifier("signOutButton")
    }

    @ViewBuilder
    private var signedOut: some View {
        Text("Sign in with an existing passkey or create one for a new account.")
            .font(.footnote)
            .foregroundStyle(.secondary)

        TextField("Email (Optional)", text: $email)
            .textContentType(.emailAddress)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .accessibilityIdentifier("passkeyEmail")

        Button {
            Task { await passkeys.signIn(email: email) }
        } label: {
            Text("Sign In with a Passkey")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .disabled(isBusy)
        .accessibilityIdentifier("signInPasskeyButton")

        TextField("Name for New Account", text: $displayName)
            .textContentType(.name)
            .accessibilityIdentifier("passkeyDisplayName")
        TextField("Invite Code (Optional)", text: $invite)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .accessibilityIdentifier("passkeyInvite")

        Button {
            Task { await passkeys.createPasskey(displayName: displayName, email: email, invite: invite) }
        } label: {
            Text("Create a Passkey")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .disabled(isBusy || displayName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .accessibilityIdentifier("createPasskeyButton")
    }
}
