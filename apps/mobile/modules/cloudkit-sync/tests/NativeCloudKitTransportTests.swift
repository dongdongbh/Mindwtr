import CloudKit
import Foundation
import XCTest
@testable import CloudKitAttachmentErrorClassifier

final class NativeCloudKitTransportTests: XCTestCase {
    private func manager(_ scheduler: @escaping (CKDatabaseOperation) -> Void) -> CloudKitSyncManager {
        CloudKitSyncManager(containerIdentifier: "iCloud.synthetic.native-tests", zoneName: "SyntheticZone", operationScheduler: scheduler)
    }
    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }
    private func ck(_ code: CKError.Code, userInfo: [String: Any] = [:]) -> NSError {
        NSError(domain: CKErrorDomain, code: code.rawValue, userInfo: userInfo)
    }
    private func failure(_ operation: CKDatabaseOperation) {
        let error = CancellationError()
        if let op = operation as? CKQueryOperation { op.queryResultBlock?(.failure(error)) }
        else if let op = operation as? CKFetchRecordsOperation { op.fetchRecordsResultBlock?(.failure(error)) }
        else if let op = operation as? CKModifyRecordsOperation { op.modifyRecordsResultBlock?(.failure(error)) }
        else if let op = operation as? CKModifyRecordZonesOperation { op.modifyRecordZonesResultBlock?(.failure(error)) }
        else if let op = operation as? CKFetchRecordZoneChangesOperation { op.fetchRecordZoneChangesResultBlock?(.failure(error)) }
        else { XCTFail("Unexpected SDK operation") }
    }

    func testExplicitConfigurationAndRNSharedDefaultsRemainSeparate() throws {
        XCTAssertEqual(CloudKitSyncManager.shared.containerID, "iCloud.tech.dongdongbh.mindwtr")
        XCTAssertEqual(CloudKitSyncManager.shared.zoneName, "MindwtrZone")
        XCTAssertEqual(CloudKitSyncManager.shared.subscriptionID, "MindwtrZoneSubscription")
        XCTAssertNoThrow(try NativeCloudKitTransport(containerIdentifier: "iCloud.synthetic.native-tests", zoneName: "SyntheticZone"))
        for value in ["", "iCloud.", "iCloud..synthetic", "https://example.invalid", "iCloud.synthetic\n"] {
            XCTAssertThrowsError(try NativeCloudKitTransport(containerIdentifier: value, zoneName: "SyntheticZone"))
        }
        XCTAssertThrowsError(try NativeCloudKitTransport(containerIdentifier: "iCloud.synthetic", zoneName: ""))
    }

    func testClosedInputsAndTypedMetadataRefuseBeforeSDKAdmission() async throws {
        let calls = CloudKitTestLocked(0)
        let original = manager { operation in calls.update { $0 += 1 }; DispatchQueue.global().async { self.failure(operation) } }
        let transport = NativeCloudKitTransport(manager: original)
        for text in ["{}", "null", "[1]", "[{}]", "[{\"id\":\"one\",\"rev\":true}]", "[{\"id\":\"one\",\"tags\":[1]}]",
                     "[{\"id\":\"one\",\"isFocusedToday\":1}]", "[{\"id\":\"one\"},{\"id\":\"one\"}]"] {
            do { _ = try await transport.saveRecords(recordType: "MindwtrTask", recordsJSON: text); XCTFail("Invalid input must refuse") }
            catch { XCTAssertEqual((error as? NativeCloudKitTransportError)?.code, .invalidInput) }
        }
        do { _ = try await transport.fetchAllRecords(recordType: "Unknown"); XCTFail("Unknown type must refuse") } catch {}
        for path in ["relative", "file:///synthetic/asset", "/synthetic/../asset", "/synthetic/./asset", "/synthetic/"] {
            do { _ = try await transport.fetchAttachmentAsset(recordName: "asset", targetPath: path); XCTFail("Plain owned path required") } catch {}
        }
        for metadata in ["[]", "{}", "{\"attachmentId\":\"a\",\"ownerId\":\"o\",\"ownerType\":\"unknown\",\"title\":\"t\",\"updatedAt\":\"now\"}"] {
            do { _ = try await transport.saveAttachmentAsset(recordName: "asset", filePath: "/synthetic/asset", metadataJSON: metadata); XCTFail("Typed metadata required") } catch {}
        }
        do { _ = try await transport.saveRecords(recordType: "MindwtrTask", recordsJSON: String(repeating: " ", count: NativeCloudKitTransport.maximumJSONBytes + 1)); XCTFail("Bounded JSON required") } catch {}
        XCTAssertEqual(calls.value, 0)
    }

    func testProjectCalendarReferenceRoundtripKeepsExplicitRemovalAndOmittedUpdates() throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        let reference: [String: Any] = ["sourceId": "feed", "uid": "event", "sourceName": "Calendar", "title": "Meeting",
            "start": "2026-11-01T10:00:00.000Z", "end": "2026-11-01T11:00:00.000Z", "allDay": false]
        let record = try XCTUnwrap(CloudKitRecordMapper.record(from: ["id": "project", "calendarReference": reference],
            recordType: "MindwtrProject", zoneID: zone))
        XCTAssertEqual((CloudKitRecordMapper.json(from: record)["calendarReference"] as? NSDictionary), reference as NSDictionary)
        CloudKitRecordMapper.updateRecord(record, from: ["id": "project"], recordType: "MindwtrProject")
        XCTAssertEqual((CloudKitRecordMapper.json(from: record)["calendarReference"] as? NSDictionary), reference as NSDictionary)
        CloudKitRecordMapper.updateRecord(record, from: ["id": "project", "calendarReference": NSNull()], recordType: "MindwtrProject")
        XCTAssertEqual(record["calendarReference"] as? String, "null")
        XCTAssertTrue(CloudKitRecordMapper.json(from: record)["calendarReference"] is NSNull)
        XCTAssertTrue(NativeCloudKitTransport.mappedRecord(record)["calendarReference"] is NSNull)
        CloudKitRecordMapper.updateRecord(record, from: ["id": "project"], recordType: "MindwtrProject")
        XCTAssertTrue(CloudKitRecordMapper.json(from: record)["calendarReference"] is NSNull)
    }

    func testTaskBoardOrderRoundTripsAndClearsOnlyWhenTheTaskDropsIt() throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        let values = try NativeCloudKitTransport.records(#"[{"id":"board","title":"Card","boardOrder":3072}]"#, recordType: "MindwtrTask")
        let record = try XCTUnwrap(CloudKitRecordMapper.record(from: values[0], recordType: "MindwtrTask", zoneID: zone))
        XCTAssertEqual(record["boardOrder"] as? Int64, 3072)
        XCTAssertEqual(NativeCloudKitTransport.mappedRecord(record)["boardOrder"] as? Int64, 3072)
        CloudKitRecordMapper.updateRecord(record, from: ["id": "board", "title": "Card", "boardOrder": 1024], recordType: "MindwtrTask")
        XCTAssertEqual(record["boardOrder"] as? Int64, 1024)
        CloudKitRecordMapper.updateRecord(record, from: ["id": "board", "title": "Card"], recordType: "MindwtrTask")
        XCTAssertNil(record["boardOrder"])
        XCTAssertThrowsError(try NativeCloudKitTransport.records(#"[{"id":"board","boardOrder":1.5}]"#, recordType: "MindwtrTask"))
    }

    func testRecordUpdateLeavesKeysOutsideTheMapperUntouched() throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        let record = try XCTUnwrap(CloudKitRecordMapper.record(from: ["id": "board", "title": "Card"], recordType: "MindwtrTask", zoneID: zone))
        record["futureClientField"] = Int64(3072) as CKRecordValue
        CloudKitRecordMapper.updateRecord(record, from: ["id": "board", "title": "Renamed"], recordType: "MindwtrTask")
        XCTAssertEqual(record["futureClientField"] as? Int64, 3072)
        XCTAssertEqual(record["title"] as? String, "Renamed")
    }

    func testCanonicalMapperRoundtripPreservesBOMNestedAttachmentAndDistinctUnicodeIDs() throws {
        let raw = #"[{"id":"\uFEFFfirst","title":"\uFEFFtitle","status":"next","rev":3,"isFocusedToday":true,"description":"note","contexts":["@home"],"attachments":[{"id":"asset","title":"\uFEFFasset"}]},{"id":"é","title":"Composed"},{"id":"e\u0301","title":"Decomposed"}]"#
        let values = try NativeCloudKitTransport.records(raw, recordType: "MindwtrTask")
        XCTAssertEqual(values.count, 3)
        let expected = String(decoding: [0xef, 0xbb, 0xbf] + Array("first".utf8), as: UTF8.self)
        XCTAssertEqual(Data(try XCTUnwrap(values[0]["id"] as? String).utf8), Data(expected.utf8))
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        let record = try XCTUnwrap(CloudKitRecordMapper.record(from: values[0], recordType: "MindwtrTask", zoneID: zone))
        XCTAssertEqual(record["taskDescription"] as? String, "note")
        let mapped = NativeCloudKitTransport.mappedRecord(record)
        XCTAssertEqual(Data(try XCTUnwrap(mapped["id"] as? String).utf8), Data(expected.utf8))
        XCTAssertEqual(Data(try XCTUnwrap(mapped["title"] as? String).utf8), Data("\u{FEFF}title".utf8))
        let attachments = try XCTUnwrap(mapped["attachments"] as? [[String: Any]])
        XCTAssertEqual(Data(try XCTUnwrap(attachments[0]["title"] as? String).utf8), Data("\u{FEFF}asset".utf8))
        XCTAssertEqual(Set(values.compactMap { ($0["id"] as? String).map { Data($0.utf8) } }).count, 3)
        let metadata = try NativeCloudKitTransport.metadata(#"{"attachmentId":"asset","ownerType":"task","ownerId":"one","title":"\uFEFFasset","updatedAt":"now"}"#, recordName: "asset-record")
        XCTAssertEqual(Data(try XCTUnwrap(metadata["title"] as? String).utf8), Data("\u{FEFF}asset".utf8))
        let stable = try NativeCloudKitTransport.records(NativeCloudKitTransport.encode([mapped]), recordType: "MindwtrTask")
        XCTAssertEqual(Data(try XCTUnwrap(stable[0]["id"] as? String).utf8), Data(expected.utf8))
    }

    func testQueryCollectorNeverReturnsPartialOrEmptyAfterMatchedFailure() throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        let record = CKRecord(recordType: "MindwtrTask", recordID: CKRecord.ID(recordName: "one", zoneID: zone))
        for hasRecord in [false, true] {
            let collector = NativeCloudKitQueryCollector()
            if hasRecord { collector.matched(.success(record)) }
            collector.matched(.failure(self.ck(.unknownItem)))
            XCTAssertThrowsError(try collector.finish(.success(nil))) { error in
                XCTAssertEqual((error as NSError).code, CKError.Code.partialFailure.rawValue)
            }
        }
        let partial = NativeCloudKitQueryCollector(); partial.matched(.success(record))
        XCTAssertThrowsError(try partial.finish(.failure(self.ck(.unknownItem))))
        let good = NativeCloudKitQueryCollector(); good.matched(.success(record))
        XCTAssertEqual(try good.finish(.success(nil)).records.map { $0.recordID.recordName }, ["one"])
    }

    func testActualManagerDistinguishesInitialAbsentSchemaFromPartialQueryFailure() async throws {
        for matchedFailure in [false, true] {
            let original = manager { operation in
                DispatchQueue.global().async {
                    guard let op = operation as? CKQueryOperation else { XCTFail("Query operation expected"); self.failure(operation); return }
                    if matchedFailure { op.recordMatchedBlock?(CKRecord.ID(recordName: "failed"), .failure(self.ck(.unknownItem))) }
                    op.queryResultBlock?(.failure(self.ck(.unknownItem)))
                }
            }
            do {
                let records = try await original.fetchAllRecords(recordType: "MindwtrTask")
                XCTAssertFalse(matchedFailure, "A matched failure must never become absent schema")
                XCTAssertTrue(records.isEmpty)
            } catch { XCTAssertTrue(matchedFailure) }
        }
    }

    func testChangeReadMapsDocumentRecordsAndDeletionsThroughTheOwnedRegistry() async throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        var scheduled = 0
        let original = manager { operation in
            scheduled += 1
            DispatchQueue.global().async {
                guard let op = operation as? CKFetchRecordZoneChangesOperation else {
                    XCTFail("Zone change operation expected"); return
                }
                let task = CKRecord(recordType: "MindwtrTask", recordID: CKRecord.ID(recordName: "task-1", zoneID: zone))
                task["title"] = "Synthetic" as CKRecordValue
                task["rev"] = 4 as CKRecordValue
                let asset = CKRecord(recordType: "MindwtrAttachment", recordID: CKRecord.ID(recordName: "asset-1", zoneID: zone))
                op.recordWasChangedBlock?(task.recordID, .success(task))
                op.recordWasChangedBlock?(asset.recordID, .success(asset))
                op.recordWithIDWasDeletedBlock?(CKRecord.ID(recordName: "gone", zoneID: zone), "MindwtrProject")
                op.fetchRecordZoneChangesResultBlock?(.success(()))
            }
        }
        let transport = NativeCloudKitTransport(manager: original)
        let raw = try await transport.fetchChanges(changeToken: nil)
        let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        XCTAssertEqual(scheduled, 1)
        XCTAssertEqual(original.operations.count, 0)
        XCTAssertEqual(value["tokenExpired"] as? Bool, false)
        XCTAssertTrue(value["changeToken"] is NSNull)
        let records = try XCTUnwrap(value["records"] as? [String: [[String: Any]]])
        XCTAssertEqual(records["MindwtrTask"]?.first?["id"] as? String, "task-1")
        XCTAssertEqual(records["MindwtrTask"]?.first?["title"] as? String, "Synthetic")
        XCTAssertEqual(records["MindwtrAttachment"]?.map { $0.keys.sorted() }, [["id"]])
        XCTAssertEqual((value["deletedIDs"] as? [String: [String]])?["MindwtrProject"], ["gone"])
    }

    func testIDOnlyChangeReadAsksCloudKitForNoFieldsAndAnswersOnlyIDs() async throws {
        let zone = CKRecordZone.ID(zoneName: "SyntheticZone", ownerName: CKCurrentUserDefaultName)
        var desiredKeys: [[CKRecord.FieldKey]?] = []
        let original = manager { operation in
            DispatchQueue.global().async {
                guard let op = operation as? CKFetchRecordZoneChangesOperation else { XCTFail("Zone change operation expected"); return }
                desiredKeys = op.configurationsByRecordZoneID?.values.map(\.desiredKeys) ?? []
                let task = CKRecord(recordType: "MindwtrTask", recordID: CKRecord.ID(recordName: "task-1", zoneID: zone))
                task["title"] = "Synthetic" as CKRecordValue
                op.recordWasChangedBlock?(task.recordID, .success(task))
                op.fetchRecordZoneChangesResultBlock?(.success(()))
            }
        }
        let raw = try await NativeCloudKitTransport(manager: original).fetchChanges(changeToken: nil, idsOnly: true)
        let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        XCTAssertEqual(desiredKeys.count, 1)
        XCTAssertEqual(desiredKeys.first ?? nil, [])
        XCTAssertEqual((value["records"] as? [String: [[String: String]]])?["MindwtrTask"], [["id": "task-1"]])
    }

    func testExpiredReadPositionAnswersTokenExpiredAndBadPositionsRefuseBeforeSDKAdmission() async throws {
        var scheduled = 0
        let original = manager { operation in
            scheduled += 1
            DispatchQueue.global().async {
                guard let op = operation as? CKFetchRecordZoneChangesOperation else { XCTFail("Zone change operation expected"); return }
                op.fetchRecordZoneChangesResultBlock?(.failure(self.ck(.changeTokenExpired)))
            }
        }
        let transport = NativeCloudKitTransport(manager: original)
        let raw = try await transport.fetchChanges(changeToken: nil)
        let value = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])
        XCTAssertEqual(value["tokenExpired"] as? Bool, true)
        for bad in ["not base64!", String(repeating: "A", count: 65_540)] {
            do { _ = try await transport.fetchChanges(changeToken: bad); XCTFail("A bad read position must refuse") }
            catch { XCTAssertEqual((error as? NativeCloudKitTransportError)?.code, .invalidInput) }
        }
        XCTAssertEqual(scheduled, 1)
    }

    func testZoneGoneDuringChangeReadKeepsTheStableZoneGoneCode() async throws {
        let original = manager { operation in
            DispatchQueue.global().async {
                guard let op = operation as? CKFetchRecordZoneChangesOperation else { XCTFail("Zone change operation expected"); return }
                op.fetchRecordZoneChangesResultBlock?(.failure(self.ck(.zoneNotFound)))
            }
        }
        do { _ = try await NativeCloudKitTransport(manager: original).fetchChanges(changeToken: nil); XCTFail("A missing zone must fail") }
        catch { XCTAssertEqual((error as? NativeCloudKitTransportError)?.code, .zoneGone) }
    }

    func testRegistryRetirementCancelsOwnedOperationsAndRefusesFurtherAdmission() throws {
        let registry = NativeCloudKitOperationRegistry(), operation = CKModifyRecordsOperation()
        var admitted = 0
        try registry.schedule(operation) { _ in admitted += 1 }
        XCTAssertEqual(registry.count, 1); registry.cancelOperations()
        XCTAssertTrue(operation.isCancelled); XCTAssertEqual(registry.count, 1)
        XCTAssertThrowsError(try registry.schedule(CKModifyRecordsOperation()) { _ in admitted += 1 })
        XCTAssertEqual(admitted, 1); XCTAssertThrowsError(try registry.checkActive())
        registry.complete(operation); XCTAssertEqual(registry.count, 0)
    }

    func testCancellationDuringPrefetchPreventsAnyLaterSaveBatch() async throws {
        let entered = expectation(description: "prefetch admitted"), operation = CloudKitTestLocked<CKFetchRecordsOperation?>(nil)
        let writes = CloudKitTestLocked(0)
        let original = manager { op in
            if let fetch = op as? CKFetchRecordsOperation { operation.update { $0 = fetch }; entered.fulfill() }
            else { writes.update { $0 += 1 }; DispatchQueue.global().async { self.failure(op) } }
        }
        let running = Task { try await original.saveRecords([["id": "one", "title": "Synthetic"]], recordType: "MindwtrTask") }
        await fulfillment(of: [entered], timeout: 2)
        original.cancelOperations()
        let fetch = try XCTUnwrap(operation.value); XCTAssertTrue(fetch.isCancelled)
        fetch.fetchRecordsResultBlock?(.success(()))
        do { _ = try await running.value; XCTFail("Retired owner must refuse") } catch {}
        XCTAssertEqual(writes.value, 0)
    }

    func testNativeAssetConsumerReceivesSDKURLAndMetadataAndCancellationIsSticky() async throws {
        for cancelInsideConsumer in [false, true] {
            let providerURL = URL(fileURLWithPath: "/synthetic/cloudkit-provider-asset")
            let original = manager { operation in
                DispatchQueue.global().async {
                    guard let op = operation as? CKFetchRecordsOperation, let id = op.recordIDs?.first else {
                        XCTFail("Asset record fetch expected"); self.failure(operation); return
                    }
                    let record = CKRecord(recordType: "MindwtrAttachment", recordID: id)
                    record["asset"] = CKAsset(fileURL: providerURL)
                    record["title"] = "\u{FEFF}asset" as CKRecordValue
                    op.perRecordResultBlock?(id, .success(record))
                    op.fetchRecordsResultBlock?(.success(()))
                }
            }
            let transport = NativeCloudKitTransport(manager: original), calls = CloudKitTestLocked(0)
            do {
                let result = try await transport.fetchAttachmentAsset(recordName: "asset-record") { source, metadata in
                    calls.update { $0 += 1 }
                    XCTAssertEqual(source, providerURL)
                    let value = try JSONDecoder().decode([String: String].self, from: Data(metadata.utf8))
                    XCTAssertEqual(value["recordName"], "asset-record")
                    XCTAssertEqual(Data(try XCTUnwrap(value["title"]).utf8), Data("\u{FEFF}asset".utf8))
                    XCTAssertNil(value["filePath"], "SDK source is separate from returned metadata")
                    if cancelInsideConsumer { await transport.cancelOperations() }
                }
                XCTAssertFalse(cancelInsideConsumer)
                XCTAssertFalse(result.isEmpty)
            } catch {
                XCTAssertTrue(cancelInsideConsumer)
                XCTAssertEqual((error as? NativeCloudKitTransportError)?.code, .cancelled)
            }
            XCTAssertEqual(calls.value, 1)
            if cancelInsideConsumer {
                do { _ = try await transport.fetchAllRecords(recordType: "MindwtrTask"); XCTFail("Retired owner must refuse") }
                catch { XCTAssertEqual((error as? NativeCloudKitTransportError)?.code, .cancelled) }
            }
        }
    }

    func testSanitizedErrorClassificationRetainsOnlyStableCodeAndRetryDelay() {
        let zone = ck(.partialFailure, userInfo: [CKPartialErrorsByItemIDKey: ["one": ck(.zoneNotFound)]])
        XCTAssertEqual(NativeCloudKitTransport.classify(zone).code, .zoneGone)
        XCTAssertEqual(NativeCloudKitTransport.classify(NSError(domain: "MindwtrCloudKit", code: 1002), attachment: true).code, .attachmentNotFound)
        let limited = ck(.requestRateLimited, userInfo: [CKErrorRetryAfterKey: 7, NSLocalizedDescriptionKey: "PRIVATE provider detail"])
        let mapped = NativeCloudKitTransport.classify(limited)
        XCTAssertEqual(mapped.code, .transient); XCTAssertEqual(mapped.retryAfterSeconds, 7)
        XCTAssertFalse(mapped.localizedDescription.contains("PRIVATE"))
        XCTAssertEqual(NativeCloudKitTransport.classify(CancellationError()).code, .cancelled)
    }
}

private final class CloudKitTestLocked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value { lock.lock(); defer { lock.unlock() }; return stored }
    func update(_ body: (inout Value) -> Void) { lock.lock(); defer { lock.unlock() }; body(&stored) }
}
