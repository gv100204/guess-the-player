import Capacitor
import Foundation
import Security

// Il testo sta nel Portachiavi, che oggi non viene svuotato quando si
// disinstalla l'app. "ThisDeviceOnly": non passa ad altri dispositivi.
@objc(MemoriaPlugin)
public class MemoriaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MemoriaPlugin"
    public let jsName = "Memoria"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "leggi", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scrivi", returnType: CAPPluginReturnPromise)
    ]

    private let voce: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "app.manyshirts.game",
        kSecAttrAccount as String: "prova"
    ]

    @objc func leggi(_ call: CAPPluginCall) {
        var query = voce
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve([:])
        } else if status == errSecSuccess, let data = item as? Data, let testo = String(data: data, encoding: .utf8) {
            call.resolve(["testo": testo])
        } else {
            call.reject("Portachiavi non leggibile: \(status)")
        }
    }

    @objc func scrivi(_ call: CAPPluginCall) {
        guard let data = call.getString("testo")?.data(using: .utf8) else {
            call.reject("Manca il testo")
            return
        }
        var status = SecItemUpdate(voce as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var nuova = voce
            nuova[kSecValueData as String] = data
            nuova[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(nuova as CFDictionary, nil)
        }
        if status == errSecSuccess { call.resolve() } else { call.reject("Portachiavi non scrivibile: \(status)") }
    }
}
