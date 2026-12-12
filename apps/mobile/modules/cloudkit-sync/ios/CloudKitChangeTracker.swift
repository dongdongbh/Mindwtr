import CloudKit
import Foundation


enum CloudKitChangeTracker {

    struct ChangeResult {
        var changedRecords: [CKRecord] = []
        var deletedRecordIDs: [(recordName: String, recordType: String)] = []
        var newChangeToken: String?
        var moreComing: Bool = false
    }


    static func fetchChanges(
        database: @autoclosure () -> CKDatabase,
        zoneID: CKRecordZone.ID,
        changeTokenBase64: String?,
        desiredKeys: [CKRecord.FieldKey]? = nil,
        schedule: ((CKDatabaseOperation, (Error) -> Void) -> Void)? = nil,
        complete: ((CKDatabaseOperation) -> Void)? = nil
    ) async throws -> ChangeResult {
        let previousToken = deserializeToken(changeTokenBase64)

        let config = CKFetchRecordZoneChangesOperation.ZoneConfiguration()
        config.previousServerChangeToken = previousToken
        config.desiredKeys = desiredKeys

        let op = CKFetchRecordZoneChangesOperation(recordZoneIDs: [zoneID], configurationsByRecordZoneID: [zoneID: config])
        op.fetchAllChanges = true
        op.qualityOfService = .userInitiated
        CloudKitOperationTimeouts.apply(to: op)


        let callbackQueue = DispatchQueue(label: "tech.dongdongbh.mindwtr.changetracker")

        return try await withCheckedThrowingContinuation { continuation in
            var result = ChangeResult()
            var tokenExpired = false
            var zoneError: Error?

            op.recordWasChangedBlock = { _, recordResult in
                if case .success(let record) = recordResult {
                    callbackQueue.sync { result.changedRecords.append(record) }
                }
            }

            op.recordWithIDWasDeletedBlock = { recordID, recordType in
                callbackQueue.sync {
                    result.deletedRecordIDs.append((
                        recordName: recordID.recordName,
                        recordType: recordType
                    ))
                }
            }

            op.recordZoneFetchResultBlock = { _, zoneResult in
                callbackQueue.sync {
                    switch zoneResult {
                    case .success(let (serverChangeToken, _, moreComing)):
                        result.newChangeToken = serializeToken(serverChangeToken)
                        result.moreComing = moreComing
                    case .failure(let error):

                        if let ckError = error as? CKError, ckError.code == .changeTokenExpired {
                            tokenExpired = true
                        } else {
                            zoneError = error
                        }
                        NSLog("[CloudKitChangeTracker] Zone fetch error: \(error.localizedDescription)")
                    }
                }
            }

            op.fetchRecordZoneChangesResultBlock = { overallResult in
                complete?(op)
                callbackQueue.sync {

                    if tokenExpired {
                        continuation.resume(throwing: ChangeTokenExpiredError())
                        return
                    }
                    if let zoneErr = zoneError {
                        continuation.resume(throwing: zoneErr)
                        return
                    }
                    switch overallResult {
                    case .success:
                        continuation.resume(returning: result)
                    case .failure(let error):

                        if let ckError = error as? CKError, ckError.code == .changeTokenExpired {
                            continuation.resume(throwing: ChangeTokenExpiredError())
                        } else {
                            continuation.resume(throwing: error)
                        }
                    }
                }
            }

            if let schedule {
                schedule(op) { continuation.resume(throwing: $0) }
            } else {
                database().add(op)
            }
        }
    }


    static func serializeToken(_ token: CKServerChangeToken?) -> String? {
        guard let token = token else { return nil }
        do {
            let data = try NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true)
            return data.base64EncodedString()
        } catch {
            NSLog("[CloudKitChangeTracker] Failed to serialize change token: \(error)")
            return nil
        }
    }

    static func deserializeToken(_ base64: String?) -> CKServerChangeToken? {
        guard let base64 = base64, !base64.isEmpty,
              let data = Data(base64Encoded: base64) else { return nil }
        do {
            return try NSKeyedUnarchiver.unarchivedObject(ofClass: CKServerChangeToken.self, from: data)
        } catch {
            NSLog("[CloudKitChangeTracker] Failed to deserialize change token: \(error)")
            return nil
        }
    }
}


struct ChangeTokenExpiredError: Error {
    var localizedDescription: String { "CloudKit change token expired; full fetch required" }
}
