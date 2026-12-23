import socket, struct, time
q = struct.pack('>6H', 0, 0, 1, 0, 0, 0) + b'\x07_mousse\x04_tcp\x05local\x00' + struct.pack('>2H', 12, 1)
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('', 5353))
s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton('224.0.0.251') + socket.inet_aton('192.168.77.9')); s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton('192.168.77.9')); s.settimeout(0.5)
end, last, got = time.time() + 6, 0, 0
while time.time() < end:
    if time.time() - last > 2: s.sendto(q, ('224.0.0.251', 5353)); last = time.time()
    try:
        d, a = s.recvfrom(9000)
        if a[0] != '192.168.77.9': got += 1; print('answer from', a, len(d), b'mousse-' in d)
    except socket.timeout: pass
print('answers', got)
