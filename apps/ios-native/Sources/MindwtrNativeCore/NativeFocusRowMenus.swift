import Foundation

public enum NativeFocusRowMenus {
    public static func reviewMenus(_ reply: [String: Any], requested: [String]) -> [String: [String: Any]]? {
        guard Set(reply.keys) == ["defer", "review", "pick"], reply["pick"] is NSNull, reply["defer"] is [String: Any],
              let review = reply["review"] as? [String: Any] else { return nil }
        var menus: [String: [String: Any]] = [:]
        for (taskID, value) in review {
            guard requested.contains(taskID), let menu = value as? [String: Any], validReviewMenu(menu, taskID: taskID) else { return nil }
            menus[taskID] = menu
        }
        return menus
    }

    private static func validReviewMenu(_ menu: [String: Any], taskID: String) -> Bool {
        guard Set(menu.keys) == ["title", "cancel", "options"], menu["title"] is String,
              (menu["cancel"] as? String)?.isEmpty == false,
              let options = menu["options"] as? [[String: Any]], options.count == 2 else { return false }
        return options.allSatisfy { option in
            guard Set(option.keys) == ["label", "action"], (option["label"] as? String)?.isEmpty == false,
                  let action = option["action"] as? [String: Any] else { return false }
            return Set(action.keys) == ["type", "taskId", "advance", "taskRevision"]
                && action["type"] as? String == "markTaskReviewed" && action["taskId"] as? String == taskID
                && action["advance"] is Bool && (action["taskRevision"] as? String)?.isEmpty == false
        }
    }
}
