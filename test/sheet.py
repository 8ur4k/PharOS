import sys;from PIL import Image
f=sys.argv[1:];n=len(f);c=Image.new('RGB',(1930,((n+1)//2)*511),(90,90,90))
for i,x in enumerate(f): c.paste(Image.open(f'/srv/g51/tmp/n{x}.png').convert('RGB').resize((960,506),Image.LANCZOS),((i%2)*970,(i//2)*511))
c.save('/tmp/sheet.png')
