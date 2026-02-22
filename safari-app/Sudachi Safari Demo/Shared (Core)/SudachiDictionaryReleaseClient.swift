import Foundation

enum SudachiDictionaryReleaseError: Error, LocalizedError {
    case httpFailed(String, Int)
    case invalidGitHubResponse
    case noAssetFound
    case invalidOfficialRedirect(String)
    case noResult

    var errorDescription: String? {
        switch self {
        case .httpFailed(let url, let status):
            return "Download failed (\(status)): \(url)"
        case .invalidGitHubResponse:
            return "GitHub Releases API response was invalid."
        case .noAssetFound:
            return "Could not find a SudachiDict full asset in the latest release."
        case .invalidOfficialRedirect(let location):
            return "Official latest redirect location was invalid: \(location)"
        case .noResult:
            return "Failed to resolve latest release URL."
        }
    }
}

final class SudachiDictionaryReleaseClient {
    private let session: URLSession

    nonisolated init(session: URLSession = .shared) {
        self.session = session
    }

    var officialLatestAliasURL: URL {
        URL(string: "https://sudachi.s3.ap-northeast-1.amazonaws.com/sudachidict/sudachi-dictionary-latest-full.zip")!
    }

    private var officialBucketBaseURL: URL {
        URL(string: "https://sudachi.s3.ap-northeast-1.amazonaws.com")!
    }

    private func buildRequest(url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        request.setValue("Sudachi-Safari-Demo/1.0", forHTTPHeaderField: "User-Agent")
        request.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
        return request
    }

    private func requestJSON(url: URL) async throws -> Any {
        let request = buildRequest(url: url)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
            throw SudachiDictionaryReleaseError.httpFailed(url.absoluteString, (response as? HTTPURLResponse)?.statusCode ?? -1)
        }
        return try JSONSerialization.jsonObject(with: data)
    }

    private func makeHeadRequest(url: URL) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = "HEAD"
        request.timeoutInterval = 20
        return request
    }

    private func isVersionedFullZipURL(_ url: URL) -> Bool {
        let path = url.path.lowercased()
        return path.contains("sudachi-dictionary-")
            && path.contains("-full.zip")
    }

    private func resolveOfficialRedirectLocation(_ location: String) throws -> URL {
        if let absolute = URL(string: location), absolute.scheme != nil {
            return absolute
        }

        guard let resolved = URL(string: location, relativeTo: officialBucketBaseURL)?.absoluteURL else {
            throw SudachiDictionaryReleaseError.invalidOfficialRedirect(location)
        }
        return resolved
    }

    func resolveOfficialLatestFullZipURL() async throws -> URL {
        let request = makeHeadRequest(url: officialLatestAliasURL)
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...399).contains(http.statusCode) else {
            throw SudachiDictionaryReleaseError.httpFailed(officialLatestAliasURL.absoluteString, (response as? HTTPURLResponse)?.statusCode ?? -1)
        }

        if let redirectLocation = http.value(forHTTPHeaderField: "x-amz-website-redirect-location"),
           !redirectLocation.isEmpty {
            return try resolveOfficialRedirectLocation(redirectLocation)
        }

        if let resolvedURL = response.url, isVersionedFullZipURL(resolvedURL) {
            return resolvedURL
        }

        if let contentLengthRaw = http.value(forHTTPHeaderField: "Content-Length"),
           let contentLength = Int64(contentLengthRaw),
           contentLength > 0 {
            return officialLatestAliasURL
        }

        throw SudachiDictionaryReleaseError.noAssetFound
    }

    private func parseAssets(_ releaseObject: [String: Any]) -> [(String, URL)] {
        guard let assets = releaseObject["assets"] as? [[String: Any]] else {
            return []
        }
        return assets.compactMap { asset -> (String, URL)? in
            guard
                let name = asset["name"] as? String,
                let urlString = asset["browser_download_url"] as? String,
                let url = URL(string: urlString)
            else {
                return nil
            }
            return (name.lowercased(), url)
        }
    }

    private func selectBestDicURL(from candidates: [(String, URL)]) -> URL? {
        let scored = candidates.compactMap { entry -> (Int, URL)? in
            let name = entry.0
            guard name.hasSuffix(".dic") else { return nil }
            var score = 0
            if name.contains("system_full") { score += 400 }
            if name.contains("full") { score += 200 }
            if name.contains("system") { score += 50 }
            return (score, entry.1)
        }
        return scored.max(by: { $0.0 < $1.0 })?.1
    }

    private func selectBestZipURL(from candidates: [(String, URL)]) -> URL? {
        let scored = candidates.compactMap { entry -> (Int, URL)? in
            let name = entry.0
            guard name.hasSuffix(".zip") else { return nil }
            var score = 0
            if name.contains("full") { score += 200 }
            if name.contains("system") { score += 50 }
            return (score, entry.1)
        }
        return scored.max(by: { $0.0 < $1.0 })?.1
    }

    private func fetchBestAssetURLFromRecentReleases() async throws -> URL? {
        let releasesURL = URL(string: "https://api.github.com/repos/WorksApplications/SudachiDict/releases?per_page=30")!
        let json = try await requestJSON(url: releasesURL)
        guard let releases = json as? [[String: Any]] else {
            throw SudachiDictionaryReleaseError.invalidGitHubResponse
        }
        for release in releases {
            let assets = parseAssets(release)
            if let dic = selectBestDicURL(from: assets) {
                return dic
            }
            if let zip = selectBestZipURL(from: assets) {
                return zip
            }
        }
        return nil
    }

    func fetchLatestFullAssetURL() async throws -> URL {
        let endpoint = URL(string: "https://api.github.com/repos/WorksApplications/SudachiDict/releases/latest")!
        let json = try await requestJSON(url: endpoint)
        guard let obj = json as? [String: Any] else {
            throw SudachiDictionaryReleaseError.invalidGitHubResponse
        }
        let candidates = parseAssets(obj)

        if let bestDic = selectBestDicURL(from: candidates) {
            return bestDic
        }
        if let bestZip = selectBestZipURL(from: candidates) {
            return bestZip
        }

        if let historical = try await fetchBestAssetURLFromRecentReleases() {
            return historical
        }

        throw SudachiDictionaryReleaseError.noAssetFound
    }

    func fetchLatestFullAssetURLBlocking() throws -> URL {
        let semaphore = DispatchSemaphore(value: 0)
        var result: Result<URL, Error>?

        Task {
            defer { semaphore.signal() }
            do {
                let url = try await fetchLatestFullAssetURL()
                result = .success(url)
            } catch {
                result = .failure(error)
            }
        }

        semaphore.wait()
        guard let result else {
            throw SudachiDictionaryReleaseError.noResult
        }
        return try result.get()
    }
}
