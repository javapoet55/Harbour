import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif

/// Keep a wall-clock time so the reminder follows the device's time zone.
struct MorningBriefTime: Equatable {
    let minutes: Int

    init(minutes: Int) {
        self.minutes = (0..<1440).contains(minutes) ? minutes : 480
    }

    init(date: Date, calendar: Calendar = .current) {
        self.init(minutes: calendar.component(.hour, from: date) * 60 + calendar.component(.minute, from: date))
    }

    var components: DateComponents {
        DateComponents(hour: minutes / 60, minute: minutes % 60)
    }

    #if canImport(UserNotifications)
    var trigger: UNCalendarNotificationTrigger {
        UNCalendarNotificationTrigger(dateMatching: components, repeats: true)
    }
    #endif

    func pickerDate(calendar: Calendar = .current, now: Date = .now) -> Date {
        calendar.nextDate(after: calendar.startOfDay(for: now).addingTimeInterval(-1),
                          matching: components, matchingPolicy: .strict) ?? now
    }
}
