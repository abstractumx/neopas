import CoreData

/// The phone's own database of what the signed-in person bought: purchases, tickets and the pass.
///
/// Core Data keeps it on the phone, so tickets open without a connection. With an iCloud
/// container set (build setting `CLOUDKIT_CONTAINER`), CloudKit copies it to the person's private
/// iCloud database and their other Apple devices.
///
/// It is a copy. The site's database stays the record of what was paid and what is valid: the
/// door scanner asks the site, never this store, so editing this data cannot create a ticket.
/// Pass entry codes are never stored: they are fetched live at the door.
@MainActor
final class LocalStore {
    static let shared = LocalStore()

    /// The iCloud container in use, or nil when the data stays on this phone only.
    let cloudContainer: String?
    private let container: NSPersistentCloudKitContainer
    private var context: NSManagedObjectContext { container.viewContext }

    private init() {
        let id = (Bundle.main.object(forInfoDictionaryKey: "CloudKitContainer") as? String ?? "").trimmingCharacters(in: .whitespaces)
        cloudContainer = id.isEmpty ? nil : id
        container = NSPersistentCloudKitContainer(name: "Neopas", managedObjectModel: Self.model)
        if let store = container.persistentStoreDescriptions.first {
            store.cloudKitContainerOptions = cloudContainer.map { NSPersistentCloudKitContainerOptions(containerIdentifier: $0) }
            // Kept on in both modes so iCloud can be switched on later without rebuilding the store.
            store.setOption(true as NSNumber, forKey: NSPersistentHistoryTrackingKey)
            store.setOption(true as NSNumber, forKey: NSPersistentStoreRemoteChangeNotificationPostOptionKey)
        }
        var failed = false
        container.loadPersistentStores { _, error in failed = error != nil }
        if failed {
            // The file could not be opened: work from memory so the app still runs; the site has the data.
            let memory = NSPersistentStoreDescription()
            memory.type = NSInMemoryStoreType
            container.persistentStoreDescriptions = [memory]
            container.loadPersistentStores { _, _ in }
        }
        context.automaticallyMergesChangesFromParent = true
        context.mergePolicy = NSMergePolicy(merge: .mergeByPropertyObjectTrumpMergePolicyType)
    }

    // MARK: Purchases and tickets

    /// Saved purchases of one account, soonest event first.
    func orders(for userId: String) -> [MyOrder] {
        let tickets = Dictionary(grouping: unique("Ticket", userId, key: "code")) { $0.string("orderId") }
        let today = Self.today()
        return unique("Purchase", userId, key: "orderId").map { p in
            let orderId = p.string("orderId")
            let end = p.value(forKey: "eventEndDate") as? String
            let date = p.string("eventDate")
            return MyOrder(
                orderId: orderId,
                paymentRef: nil,   // only needed right after paying, from the site
                quantity: p.int("quantity"),
                amount: Money(amount: p.int("amount"), currency: p.string("currency")),
                ticketName: p.string("ticketName"),
                event: .init(slug: p.string("eventSlug"), title: p.string("eventTitle"), date: date, endDate: end,
                             doors: p.value(forKey: "doors") as? String, venue: p.string("venue"), city: p.string("city"),
                             past: p.bool("eventPast") || (end ?? date) < today),
                tickets: (tickets[orderId] ?? []).sorted { $0.string("code") < $1.string("code") }
                    .map { .init(code: $0.string("code"), status: $0.string("status"), passEntry: $0.bool("passEntry")) }
            )
        }
        .sorted { ($0.event.past ? 1 : 0, $0.event.date) < ($1.event.past ? 1 : 0, $1.event.date) }
    }

    /// Makes the store equal to what the site just returned for this account.
    func save(_ orders: [MyOrder], for userId: String) {
        sync("Purchase", userId, key: "orderId", items: orders.map { o in
            (o.orderId, [
                "quantity": o.quantity, "amount": o.amount.amount, "currency": o.amount.currency, "ticketName": o.ticketName,
                "eventSlug": o.event.slug, "eventTitle": o.event.title, "eventDate": o.event.date, "eventEndDate": o.event.endDate,
                "doors": o.event.doors, "venue": o.event.venue, "city": o.event.city, "eventPast": o.event.past,
            ])
        })
        sync("Ticket", userId, key: "code", items: orders.flatMap { o in
            o.tickets.map { ($0.code, ["orderId": o.orderId, "status": $0.status, "passEntry": $0.passEntry]) }
        })
        commit()
    }

    // MARK: Pass

    func pass(for userId: String) -> MyPass? {
        guard let data = unique("Pass", userId, key: "userId").first?.value(forKey: "detail") as? Data else { return nil }
        return try? JSONDecoder().decode(MyPass.self, from: data)
    }

    func save(_ pass: MyPass?, for userId: String) {
        var items: [(String, [String: Any?])] = []
        if let pass, let detail = try? Self.encoder.encode(pass) {
            items = [(userId, ["planId": pass.plan.id, "planName": pass.plan.name, "validFrom": pass.validFrom,
                               "validUntil": pass.validUntil, "eventsPerMonth": pass.eventsPerMonth, "detail": detail])]
        }
        sync("Pass", userId, key: "userId", items: items)
        commit()
    }

    // MARK: Plumbing

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = .sortedKeys   // same pass → same bytes, so nothing is re-uploaded for no change
        return e
    }()

    private static func today() -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Date())
    }

    private func records(_ entity: String, _ userId: String) -> [NSManagedObject] {
        let request = NSFetchRequest<NSManagedObject>(entityName: entity)
        request.predicate = NSPredicate(format: "userId == %@", userId)
        request.sortDescriptors = [NSSortDescriptor(key: "updatedAt", ascending: false)]
        return (try? context.fetch(request)) ?? []
    }

    /// One record per key, the newest. iCloud cannot enforce uniqueness, so two devices that
    /// saved the same ticket leave two records; readers see one.
    private func unique(_ entity: String, _ userId: String, key: String) -> [NSManagedObject] {
        var seen = Set<String>()
        return records(entity, userId).filter { seen.insert($0.string(key)).inserted }
    }

    /// Updates, adds and removes records so they match `items`. Unchanged records are not touched,
    /// so nothing is sent to iCloud when nothing changed.
    private func sync(_ entity: String, _ userId: String, key: String, items: [(String, [String: Any?])]) {
        var existing: [String: NSManagedObject] = [:]
        for record in records(entity, userId) {
            let id = record.string(key)
            if existing[id] == nil { existing[id] = record } else { context.delete(record) }   // duplicate
        }
        for (id, values) in items {
            let record = existing.removeValue(forKey: id) ?? {
                let new = NSEntityDescription.insertNewObject(forEntityName: entity, into: context)
                new.setValue(userId, forKey: "userId")
                new.setValue(id, forKey: key)
                return new
            }()
            for (name, value) in values where !Self.same(record.value(forKey: name), value) {
                record.setValue(value ?? nil, forKey: name)
            }
            if record.hasChanges { record.setValue(Date(), forKey: "updatedAt") }
        }
        existing.values.forEach(context.delete)   // no longer on the account (refunded, cancelled)
    }

    private static func same(_ a: Any?, _ b: Any?) -> Bool {
        switch (a, b) {
        case (nil, nil): return true
        case let (a as NSObject, b as NSObject): return a.isEqual(b)
        default: return false
        }
    }

    private func commit() {
        guard context.hasChanges else { return }
        do { try context.save() } catch { context.rollback() }
    }

    /// The schema, written here so it reads in one place. iCloud needs every field optional or
    /// defaulted and no uniqueness rules, hence the shape.
    private static let model: NSManagedObjectModel = {
        func entity(_ name: String, _ fields: [(String, NSAttributeType)]) -> NSEntityDescription {
            let e = NSEntityDescription()
            e.name = name
            e.managedObjectClassName = NSStringFromClass(NSManagedObject.self)
            e.properties = ([("userId", .stringAttributeType), ("updatedAt", .dateAttributeType)] + fields).map { field, type in
                let a = NSAttributeDescription()
                a.name = field
                a.attributeType = type
                a.isOptional = true
                return a
            }
            return e
        }
        let s = NSAttributeType.stringAttributeType, i = NSAttributeType.integer64AttributeType, b = NSAttributeType.booleanAttributeType
        let model = NSManagedObjectModel()
        model.entities = [
            entity("Purchase", [("orderId", s), ("quantity", i), ("amount", i), ("currency", s), ("ticketName", s),
                                ("eventSlug", s), ("eventTitle", s), ("eventDate", s), ("eventEndDate", s), ("doors", s),
                                ("venue", s), ("city", s), ("eventPast", b)]),
            entity("Ticket", [("code", s), ("orderId", s), ("status", s), ("passEntry", b)]),
            entity("Pass", [("planId", s), ("planName", s), ("validFrom", s), ("validUntil", s), ("eventsPerMonth", i),
                            ("detail", .binaryDataAttributeType)]),
        ]
        return model
    }()
}

private extension NSManagedObject {
    func string(_ key: String) -> String { value(forKey: key) as? String ?? "" }
    func int(_ key: String) -> Int { (value(forKey: key) as? NSNumber)?.intValue ?? 0 }
    func bool(_ key: String) -> Bool { (value(forKey: key) as? NSNumber)?.boolValue ?? false }
}

#if DEBUG
extension LocalStore {
    /// Developer check, run with the launch argument `-storeSelfTest YES`: writes, re-reads,
    /// changes and removes sample purchases for an account that does not exist.
    func selfTest() -> String {
        let user = "self-test"
        func order(_ id: String, _ status: String) -> MyOrder {
            MyOrder(orderId: id, paymentRef: nil, quantity: 2, amount: Money(amount: 3000, currency: "eur"), ticketName: "General",
                    event: .init(slug: "e", title: "Event", date: "2999-01-01", endDate: nil, doors: "23:00", venue: "V", city: "C", past: false),
                    tickets: [.init(code: id + "-1", status: status, passEntry: false), .init(code: id + "-2", status: "valid", passEntry: true)])
        }
        save([order("a", "valid"), order("b", "valid")], for: user)
        save([order("a", "valid"), order("b", "valid")], for: user)   // twice: must not duplicate
        let first = orders(for: user)
        save([order("a", "used")], for: user)
        let second = orders(for: user)
        save([], for: user)
        let ok = first.count == 2 && first[0].tickets.count == 2 && first[0].amount.amount == 3000 && first[0].event.doors == "23:00"
            && first[0].tickets[1].passEntry && second.count == 1 && second[0].tickets[0].status == "used"
            && orders(for: user).isEmpty && orders(for: "someone-else").isEmpty
        return "STORE_SELF_TEST \(ok ? "ok" : "FAILED") cloud=\(cloudContainer ?? "off") first=\(first.count) second=\(second.count)"
    }
}
#endif
