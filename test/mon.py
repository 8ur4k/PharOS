import socket,sys,time
s=socket.socket(socket.AF_UNIX); s.connect('/tmp/qmon'); time.sleep(.3); s.recv(9999)
for c in sys.argv[1:]:
    if c.startswith('@'): time.sleep(float(c[1:])); continue
    s.sendall(c.encode()+b'\n'); time.sleep(.4)
