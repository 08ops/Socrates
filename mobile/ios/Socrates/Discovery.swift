import Darwin
import Foundation

/// Finds Socrates on this Wi-Fi. The Android app broadcasts "SOCRATES?"; iOS lets an app broadcast only with a
/// permission Apple grants on request, so this asks every address on the phone's network in turn (UDP 48767).
/// Socrates answers "SOCRATES <port> <computer name>" (backend/app/services/phone.py).
enum Discovery {
    static let port: UInt16 = 48767

    struct Computer {
        let address: String  // "192.168.1.20:48766"
        let name: String
    }

    static func find(wait: TimeInterval = 1.5) -> [Computer] {
        let hosts = neighbours()
        guard !hosts.isEmpty else { return [] }
        let fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard fd >= 0 else { return [] }
        defer { close(fd) }
        var timeout = timeval(tv_sec: 0, tv_usec: 200_000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        let ask = Array("SOCRATES?".utf8)
        for host in hosts {
            var to = sockaddr_in()
            to.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            to.sin_family = sa_family_t(AF_INET)
            to.sin_port = port.bigEndian
            to.sin_addr = in_addr(s_addr: host.bigEndian)
            _ = withUnsafePointer(to: &to) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    sendto(fd, ask, ask.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }

        var names: [String: String] = [:]
        var order: [String] = []
        var buffer = [UInt8](repeating: 0, count: 512)
        let size = buffer.count
        let until = Date().addingTimeInterval(wait)
        while Date() < until {
            var from = sockaddr_in()
            var length = socklen_t(MemoryLayout<sockaddr_in>.size)
            let n = withUnsafeMutablePointer(to: &from) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { recvfrom(fd, &buffer, size, 0, $0, &length) }
            }
            guard n > 0 else { continue }  // nothing yet
            let parts = String(decoding: buffer[0..<n], as: UTF8.self).split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
            guard parts.count >= 2, parts[0] == "SOCRATES", let p = Int(parts[1]) else { continue }
            let address = "\(text(UInt32(bigEndian: from.sin_addr.s_addr))):\(p)"
            let name = parts.count > 2 ? String(parts[2]) : ""
            // A computer on both Wi-Fi and a cable answers from each address: list it once.
            if names[address] != nil || (!name.isEmpty && names.values.contains(name)) { continue }
            order.append(address)
            names[address] = name
        }
        return order.map { Computer(address: $0, name: names[$0] ?? "") }
    }

    /// The addresses on the networks the phone is on: Wi-Fi, and its own hotspot. At most the 254 around it on each.
    static func neighbours() -> [UInt32] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [] }
        defer { freeifaddrs(list) }
        var hosts: [UInt32] = []
        var seen = Set<UInt32>()
        for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let ifa = item.pointee
            let flags = Int32(truncatingIfNeeded: ifa.ifa_flags)
            guard let address = ifa.ifa_addr, let netmask = ifa.ifa_netmask, address.pointee.sa_family == UInt8(AF_INET),
                  flags & IFF_UP != 0, flags & IFF_LOOPBACK == 0 else { continue }
            let name = String(cString: ifa.ifa_name)
            guard name.hasPrefix("en") || name.hasPrefix("bridge") else { continue }
            let own = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let netbits = netmask.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { UInt32(bigEndian: $0.pointee.sin_addr.s_addr) }
            let mask = netbits | 0xFFFF_FF00
            guard own >> 16 != 0xA9FE, ~mask >= 2 else { continue }  // 169.254: no network yet
            let network = own & mask
            for i in 1..<(~mask) where seen.insert(network | i).inserted {
                hosts.append(network | i)
            }
        }
        return hosts
    }

    static func text(_ ip: UInt32) -> String {
        "\(ip >> 24).\(ip >> 16 & 255).\(ip >> 8 & 255).\(ip & 255)"
    }
}
