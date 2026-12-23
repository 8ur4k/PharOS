import socket,sys,time,re
s=socket.socket(socket.AF_UNIX); s.connect('/tmp/ser.sock'); s.settimeout(1)
def rd(t,end=None):
    b=b'';e=time.time()+t
    while time.time()<e:
        try: b+=s.recv(65536)
        except socket.timeout: pass
        if end and end in b: break
    return b
s.sendall(b'\n'); rd(2)
m=b'@@SON%d@@'%int(time.time()); cmd=sys.argv[1]
s.sendall(b"stty -echo cols 250; "+cmd.encode()+b"; echo; echo '@@SO''N"+m[5:]+b"'\n")
o=rd(float(sys.argv[2]) if len(sys.argv)>2 else 60,m).decode(errors='replace')
o=re.sub(r'\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r','',o); print(o.split('@@SON')[0][-6000:])
