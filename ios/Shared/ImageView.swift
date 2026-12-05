import ImageIO
import SwiftUI

/// Zoom arithmetic for the picture viewer, kept pure for testing.
enum ImageZoomMath {
    static let minScale: CGFloat = 1
    static let maxScale: CGFloat = 5

    static func clampedScale(_ scale: CGFloat) -> CGFloat {
        min(max(scale, minScale), maxScale)
    }

    /// The size an image takes when fit inside a container, keeping its shape.
    static func fittedSize(imageSize: CGSize, container: CGSize) -> CGSize {
        guard imageSize.width > 0, imageSize.height > 0, container.width > 0, container.height > 0 else {
            return .zero
        }
        let factor = min(container.width / imageSize.width, container.height / imageSize.height)
        return CGSize(width: (imageSize.width * factor).rounded(), height: (imageSize.height * factor).rounded())
    }

    /// Keeps a zoomed picture from being dragged past its own edges.
    static func clampedOffset(_ offset: CGSize, container: CGSize, content: CGSize, scale: CGFloat) -> CGSize {
        let maxX = max(0, (content.width * scale - container.width) / 2)
        let maxY = max(0, (content.height * scale - container.height) / 2)
        return CGSize(
            width: min(max(offset.width, -maxX), maxX),
            height: min(max(offset.height, -maxY), maxY)
        )
    }
}

/// Decodes image data once, downsampled to a size the screen can show, so a
/// full-resolution photo never becomes a full-resolution bitmap in memory.
enum ImageDownsampler {
    static func decode(data: Data, maxPixelSize: CGFloat) -> UIImage? {
        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
            return UIImage(data: data)
        }
        let thumbnailOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(maxPixelSize.rounded()))
        ]
        if let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions as CFDictionary) {
            return UIImage(cgImage: thumbnail)
        }
        return UIImage(data: data)
    }
}

public struct ImageView: View {
    let data: Data

    /// Cheap identity for the decode task: the byte count and a short prefix.
    /// Hashing a whole photo on every render would cost more than the decode
    /// the task is meant to save.
    private struct DecodeKey: Hashable {
        let count: Int
        let prefix: Data
    }

    private let decodeKey: DecodeKey

    @State private var decodedImage: UIImage?
    @State private var decodeFailed = false
    @State private var scale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var scaleAtGestureStart: CGFloat?
    @State private var offsetAtDragStart: CGSize?

    public init(data: Data) {
        self.data = data
        self.decodeKey = DecodeKey(count: data.count, prefix: data.prefix(64))
    }

    public var body: some View {
        GeometryReader { proxy in
            ZStack {
                Color(UIColor.systemBackground).ignoresSafeArea()

                if let decodedImage {
                    picture(decodedImage, in: proxy.size)
                } else if decodeFailed {
                    VStack(spacing: 12) {
                        Image(systemName: "photo.badge.exclamationmark")
                            .font(.largeTitle)
                            .foregroundColor(.secondary)
                            .accessibilityHidden(true)
                        Text("This picture could not be shown.")
                            .font(.subheadline)
                            .foregroundColor(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView()
                        .accessibilityLabel("Loading picture")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        .task(id: decodeKey) {
            decodedImage = nil
            decodeFailed = false
            scale = 1
            offset = .zero
            scaleAtGestureStart = nil
            offsetAtDragStart = nil
            // Decode at twice the screen's largest side, so a modest zoom
            // stays sharp without holding the original bitmap.
            let screen = UIScreen.main.bounds
            let maxPixelSize = max(screen.width, screen.height) * UIScreen.main.scale * 2
            let imageData = data
            let image = await Task.detached(priority: .userInitiated) {
                ImageDownsampler.decode(data: imageData, maxPixelSize: maxPixelSize)
            }.value
            guard !Task.isCancelled else { return }
            if let image {
                decodedImage = image
            } else {
                decodeFailed = true
            }
        }
    }

    private func picture(_ uiImage: UIImage, in container: CGSize) -> some View {
        let fitted = ImageZoomMath.fittedSize(imageSize: uiImage.size, container: container)
        return Image(uiImage: uiImage)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: container.width, height: container.height)
            .accessibilityLabel("Shared picture")
            .accessibilityHint("Pinch to zoom.\u{00A0} Double-tap to zoom in or out.")
            .accessibilityValue("\(Int((scale * 100).rounded())) percent zoom")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment:
                    scale = ImageZoomMath.clampedScale(scale * 1.25)
                case .decrement:
                    scale = ImageZoomMath.clampedScale(scale / 1.25)
                @unknown default:
                    break
                }
                offset = ImageZoomMath.clampedOffset(offset, container: container, content: fitted, scale: scale)
                if scale <= ImageZoomMath.minScale { offset = .zero }
            }
            .scaleEffect(scale)
            .offset(offset)
            .gesture(
                MagnifyGesture()
                    .onChanged { value in
                        let start = scaleAtGestureStart ?? scale
                        if scaleAtGestureStart == nil { scaleAtGestureStart = scale }
                        scale = ImageZoomMath.clampedScale(start * value.magnification)
                        offset = ImageZoomMath.clampedOffset(offset, container: container, content: fitted, scale: scale)
                    }
                    .onEnded { _ in
                        scaleAtGestureStart = nil
                        if scale <= ImageZoomMath.minScale {
                            withAnimation(.spring()) {
                                scale = ImageZoomMath.minScale
                                offset = .zero
                            }
                        }
                    }
            )
            .simultaneousGesture(
                DragGesture()
                    .onChanged { value in
                        guard scale > ImageZoomMath.minScale else { return }
                        let start = offsetAtDragStart ?? offset
                        if offsetAtDragStart == nil { offsetAtDragStart = offset }
                        let moved = CGSize(
                            width: start.width + value.translation.width,
                            height: start.height + value.translation.height
                        )
                        offset = ImageZoomMath.clampedOffset(moved, container: container, content: fitted, scale: scale)
                    }
                    .onEnded { _ in
                        offsetAtDragStart = nil
                    }
            )
            .onTapGesture(count: 2) {
                withAnimation(.spring()) {
                    if scale > 1.5 {
                        scale = ImageZoomMath.minScale
                        offset = .zero
                    } else {
                        scale = 2.5
                    }
                }
            }
    }
}
