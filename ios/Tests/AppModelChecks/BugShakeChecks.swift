import Foundation

struct Profile { let id: String }
@MainActor final class AppModel { var profile: Profile? }
@MainActor final class UIViewController { func dismiss(animated: Bool) {} }
@MainActor final class Preferences {
  static let standard = Preferences()
  var store = [String: Bool]()
  func set(_ setting: Bool, forKey key: String) { store[key] = setting }
  func bool(forKey key: String) -> Bool { store[key] ?? false }
}
struct Sample { let acceleration = (x: 3.4, y: 0.0, z: 0.0) }
@MainActor final class CMMotionManager {
  static var made = 0, started = 0, stopped = 0
  static var available = true
  var isAccelerometerAvailable: Bool { Self.available }
  static var current: CMMotionManager?
  var accelerometerUpdateInterval = 0.0
  var handler: ((Sample?, Error?) -> Void)?
  init() { Self.made += 1 }
  func startAccelerometerUpdates(
    to queue: OperationQueue, withHandler cb: @escaping (Sample?, Error?) -> Void
  ) {
    precondition(queue == .main && accelerometerUpdateInterval == 0.1)
    Self.started += 1
    Self.current = self
    handler = cb
  }
  func stopAccelerometerUpdates() {
    Self.stopped += 1
    Self.current = nil
  }
}
@main struct BugShakeChecks {
  @MainActor static func main() {
    typealias M = CMMotionManager
    let c = BugReportCoordinator.shared
    let model = AppModel()
    func verify(_ ok: Bool, _ label: String) {
      if !ok {
        print("FAIL", label)
        exit(1)
      }
      print("PASS", label)
    }
    verify(M.made == 0, "launch does not instantiate CoreMotion")
    c.configure(model: model, active: true)
    c.setShake(true)
    verify(M.made == 0, "signed out")
    model.profile = Profile(id: "alpha")
    c.configure(model: model, active: true)
    verify(M.made == 0, "signed in without opt-in")
    c.configure(model: model, active: false)
    c.setShake(true)
    verify(M.made == 0, "background opt-in")
    c.configure(model: model, active: true)
    c.configure(model: model, active: true)
    verify(M.made == 1 && M.started == 1, "foreground opt-in starts once")
    let old = M.current!
    c.configure(model: model, active: false)
    verify(M.current == nil && M.stopped == 1, "background stops updates")
    c.configure(model: model, active: true)
    old.handler?(Sample(), nil)
    verify(c.opens == 0, "stale sample after resume discarded")
    M.current?.handler?(Sample(), nil)
    verify(c.opens == 1 && M.current == nil, "shake opens report and stops")
    c.finish()
    M.current?.handler?(Sample(), nil)
    verify(c.opens == 1 && M.current != nil, "report dismissal resumes with debounce")
    model.profile = Profile(id: "beta")
    c.configure(model: model, active: true)
    verify(M.current == nil && !c.shakeEnabled, "account switch does not inherit opt-in")
    c.setShake(true)
    M.current?.handler?(Sample(), nil)
    verify(c.opens == 2, "new account has own debounce")
    c.finish()
    c.setShake(false)
    verify(M.current == nil, "disable releases manager")
    M.available = false
    c.setShake(true)
    verify(M.current == nil, "unavailable sensor never starts")
    M.available = true
    c.configure(model: model, active: true)
    model.profile = nil
    c.configure(model: model, active: true)
    verify(M.current == nil, "sign out releases manager")
  }
}
