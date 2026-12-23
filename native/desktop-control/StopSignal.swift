import Foundation

/// Why the running batch must end early, and which pill request is the newest.
///
/// The agent picks its next batch while nothing runs here, so a request can arrive when there is no
/// batch to stop. Each batch therefore names the newest request its agent had read, and one that is
/// behind stops before its first step.
final class StopSignal {
  private let lock = NSLock()
  private var reason: String?
  private var newest = 0

  var current: String? { lock.withLock { reason } }
  func set(_ why: String) { lock.withLock { if reason == nil { reason = why } } }

  /// A new pill request: ends the running batch and returns the request's number.
  func request() -> Int {
    lock.withLock {
      newest += 1
      if reason == nil { reason = "steer" }
      return newest
    }
  }

  func begin(generation: Int) {
    lock.withLock { reason = generation < newest ? "steer" : nil }
  }
}
