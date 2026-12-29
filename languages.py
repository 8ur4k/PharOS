#!/usr/bin/env python3
"""Keeps every language whole. build.sh stops when this finds something wrong.

Collects each text of PharOS from the source and compares it with po/desktop.*.po and
po/system.*.po: nothing may be missing, left over, empty, or lose a placeholder. A language is
either complete or not there at all; then PharOS speaks English, never a mixture. The same goes for news.json, what
Software Update tells about each version.

  python3 languages.py          check
  python3 languages.py list     print the texts
"""
import glob
import json
import re
import sys
import xml.etree.ElementTree as ET

JS = re.compile(r"""\b_\(\s*'((?:[^'\\]|\\.)*)'""")
PLURAL = re.compile(r"""ngettext\('((?:[^'\\]|\\.)*)'""")
C = re.compile(r'''\b(?:T|rename_to)\("([^"]*)"|\bRENAME\((?:[^()]|\([^()]*\))*, "([^"]*)"\)''')
SETTINGS = re.compile(r'''\bP\("([^"]*)"''')
NAMES = re.compile(r'''\{"[a-z-]+", "([^"#]+)"\}''')
SH = re.compile(r"""\bt '([^']*)'""")


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def texts():
    desktop, system = {}, {}
    for f in sorted(glob.glob('src/desktop@pharos/*.js') + glob.glob('src/system/login@pharos/*.js')):
        for m in JS.findall(read(f)) + PLURAL.findall(read(f)):
            desktop.setdefault(m.replace("\\'", "'"), f)
    for f in glob.glob('src/system/apps/*.c'):
        for m in [a or b for a, b in C.findall(read(f))] + NAMES.findall(read(f)) + ['Settings\4' + m for m in SETTINGS.findall(read(f))]:
            desktop.setdefault(m, f)
    for f in glob.glob('src/desktop@pharos/schemas/*.xml'):
        for k in ET.parse(f).getroot().find('schema').iter('key'):
            if k.get('type') == 'as':
                desktop.setdefault(k.findtext('summary'), f)
    for f in sorted(glob.glob('src/apps/*.js') + glob.glob('src/system/replay/*.js') + glob.glob('src/finger/*.js')):
        for m in JS.findall(read(f)):
            system.setdefault(m.replace("\\'", "'"), f)
    for f in glob.glob('po/*.desktop.in'):
        for line in read(f).splitlines():
            m = re.match(r'(Name|Comment|Keywords|GenericName)=(.+)', line)
            if m:
                system.setdefault(m[2], f)
    f = 'po/org.pharos.update.policy.in'
    system.setdefault(ET.parse(f).getroot().findtext('.//message'), f)
    f = 'src/system/boot/bootscreen'
    for m in SH.findall(read(f)):
        system.setdefault(m, f)
    return {'desktop': desktop, 'system': system}


def entries(path):
    """msgid -> msgstr of a simple .po file; a msgctxt stands before the msgid, as gettext writes it"""
    found, now, part, context = {}, None, None, ''
    for line in read(path).splitlines() + ['msgid ""']:
        m = re.match(r'(msgid|msgstr)?(?:\[0\])?\s*"(.*)"$', line)
        if line.startswith('msgctxt "'):
            context = line[9:-1] + '\4'
        if not m:
            part = None if line.startswith(('msgid_plural', 'msgstr[')) else part
            continue
        if m[1] == 'msgid':
            if now:
                if now[0] in found:
                    sys.exit(f'{path}: twice: {now[0]}')
                found[now[0]] = now[1]
            now, part, context = [context, ''], 0, ''
        elif m[1] == 'msgstr':
            part = 1
        if part is None:
            continue
        now[part] += re.sub(r'\\(.)', lambda e: {'n': '\n', 't': '\t'}.get(e[1], e[1]), m[2])
    found.pop('', None)
    return found


def main():
    all_, wrong = texts(), []
    if sys.argv[1:] == ['list']:
        for kind in all_:
            print(f'# {kind}', *all_[kind], sep='\n')
        return
    langs = {k: {re.search(r'\.([^.]+)\.po$', f)[1] for f in glob.glob(f'po/{k}.*.po')} for k in all_}
    for lang in langs['desktop'] ^ langs['system']:
        wrong.append(f'{lang}: desktop and system belong together, one is missing')
    marks = re.compile(r'%(?:\d\$)?[sd]|%')
    for kind, want in all_.items():
        for path in sorted(glob.glob(f'po/{kind}.*.po')):
            have = entries(path)
            wrong += [f'{path}: missing: {t}' for t in want if not have.get(t)]
            wrong += [f'{path}: no longer used: {t}' for t in have if t not in want]
            for text, said in have.items():
                if sorted(marks.findall(text)) != sorted(marks.findall(said)):
                    wrong.append(f'{path}: placeholder: {text} > {said}')
                if text.endswith(';') and not said.endswith(';'):
                    wrong.append(f'{path}: a list ends with a semicolon: {text}')
                if '�' in said:
                    wrong.append(f'{path}: broken letter: {said}')
    for version, said in json.loads(read('news.json')).items():
        wrong += [f'news.json: {version}: {lang}: missing or not as many lines as in English' for lang in langs['system']
                  if len([line for line in said.get(lang, []) if line]) != len(said['en'])]
        wrong += [f'news.json: {version}: {lang}: no such language' for lang in said.keys() - langs['system'] - {'en'}]
    if wrong:
        sys.exit('\n'.join(wrong))
    print(f'{len(langs["desktop"])} languages, {sum(map(len, all_.values()))} texts each: whole')


main()
