#!/usr/bin/env python3
"""Lists every PharOS shortcut in Settings > Keyboard.

Each key of the schema that holds shortcuts ("as") must say in its <summary> what it does. A new
one shows up in Settings with the next build. The group is called PharOS, a name that needs no
translation; the texts are translated in po/desktop.*.po.
"""
import sys
import xml.etree.ElementTree as ET
from xml.sax.saxutils import quoteattr

schema = ET.parse(sys.argv[1]).getroot().find('schema')
print('<?xml version="1.0" encoding="UTF-8"?>')
print(f'<KeyListEntries group="system" schema="{schema.get("id")}" name="PharOS" package="pharos-desktop">')
for key in schema.iter('key'):
    if key.get('type') != 'as':
        continue
    text = key.findtext('summary')
    if not text:
        sys.exit(f'{key.get("name")}: a shortcut needs a <summary>')
    print(f'  <KeyListEntry name="{key.get("name")}" description={quoteattr(text)}/>')
print('</KeyListEntries>')
