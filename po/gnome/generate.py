#!/usr/bin/env python3
"""Writes the *.po files next to this script: better words for texts that come from GNOME itself.

    generate.py <folder with the system's Turkish .mo files>     (/usr/share/locale/tr/LC_MESSAGES, with ar beside tr)

Only texts that change are written. They are installed as tr_TR (en_US for English), which gettext
asks before tr and falls back from text by text, so no file of the system is replaced.
Whole texts are in EXACT and ENGLISH, words in the rules of better(). arabic.py fills the holes of GNOME's
own Arabic (installed for each Arabic country). Run it again after a new GNOME.
"""
import os, re, struct, sys
from arabic import ARABIC

HERE = os.path.dirname(os.path.abspath(__file__))
DOMAINS = '''baobab gdm gnome-bluetooth-3.0 gnome-calculator gnome-calendar gnome-clocks gnome-connections
gnome-contacts gnome-control-center-2.0 gnome-disk-utility gnome-font-viewer gnome-initial-setup gnome-logs gnome-maps
gnome-session gnome-settings-daemon gnome-shell-extensions gnome-shell gnome-software gnome-system-monitor
gnome-text-editor gtk30 gtk40 libadwaita loupe malcontent nautilus org.gnome.Characters org.gnome.Weather papers
ptyxis showtime simple-scan snapshot xdg-desktop-portal-gnome xdg-desktop-portal-gtk xdg-user-dirs-gtk yelp'''.split()

# English text (without its context and underscore) -> Turkish, in every app
COMMON = {
    'Cancel': 'Vazgeç', 'Dark Style': 'Koyu Tema', 'Dark style': 'Koyu tema', 'Light Style': 'Açık Tema', 'Light style': 'Açık tema',
    'Follow System Style': 'Sistem Temasını Kullan', 'Follow system style': 'Sistem temasını kullan', 'Interface Style': 'Arayüz Teması',
    'Power Off': 'Sistemi Kapat', 'Power Off…': 'Sistemi Kapat…', 'Power off': 'Sistemi kapat', 'Suspend': 'Uyku', 'Wi-Fi': 'Wi-Fi', 'Wi–Fi': 'Wi-Fi',
    'Dismiss': 'Kapat', 'Home': 'Ana Klasör', 'learn more': 'daha fazla bilgi', 'More Information': 'Daha Fazla Bilgi',
    'More…': 'Daha Fazla…', 'View More': 'Daha Fazla Göster', 'Test Page': 'Test Sayfası', 'Test page': 'Test sayfası',
    'Automatically Detected': 'Otomatik Algılandı', 'Automatic Suspend': 'Otomatik Uyku', 'Discard Changes?': 'Değişiklikler Silinsin mi?',
    'Discard changes?': 'Değişiklikler silinsin mi?', 'Discard': 'Değişiklikleri Sil', 'Discard…': 'Değişiklikleri Sil…', 'Discard All': 'Tümünü Sil',
    'Discard Changes': 'Değişiklikleri Sil', 'Discard Changes…': 'Değişiklikleri Sil…', 'Discard Changes and Reload': 'Değişiklikleri Sil ve Yeniden Yükle',
    'No Preference': 'Tercih Yok', 'Prefer Light': 'Açık Temayı Tercih Et', 'Prefer Dark': 'Koyu Temayı Tercih Et',
    'Prefer local file sources to AppStream': 'AppStream yerine yerel dosya kaynaklarını tercih et', 'Allow volume to exceed 100%, with reduced sound quality': 'Ses düzeyi %100’ü geçebilsin. Ses kalitesi düşebilir',
}
EXACT = {
    'gnome-shell': {
        '%A %B %-d': '%-d %B %A',
        '%s Pinned to Dash': '%s Dock’a Eklendi', '%s Unpinned From Dash': '%s Dock’tan Çıkarıldı', 'Pin to Dash': 'Dock’ta Tut', 'Unpin': 'Dock’tan Çıkar',
        'Dash': 'Dock', 'Activation of network connection failed': 'Ağ bağlantısı kurulamadı', 'Execution of “%s” failed:': '“%s” çalıştırılamadı:',
        'Force Quit': 'Çıkmaya Zorla', 'Hotspot Login': 'Ağa Giriş', 'High Contrast': 'Yüksek Kontrast',
        'Restore': 'Eski Boyutuna Getir', 'Top Bar': 'Menü Çubuğu', 'Mirror': 'Yansıt',
        'Power Off Menu': 'Sistemi Kapatma Menüsü', 'Quit': 'Çık', 'Unlock': 'Kilidi Aç', 'Uses Keyfiles': 'Anahtar Dosyası Kullanıyor', 'Take': 'Çek',
        'Inactive': 'Etkin Değil', 'Wired Settings': 'Kablolu Ağ Ayarları', 'Open Wi–Fi menu': 'Wi-Fi menüsünü aç', 'Screencast Recorded': 'Ekran Kaydı Tamamlandı',
        'It’s time to take a break. Get away from the device for %s!\0It’s time to take a break. Get away from the device for %s!': 'Mola zamanı. %s ekrandan uzaklaşın.',
        'Continue looking away for %s\0Continue looking away for %s': '%s daha uzağa bakın', 'Continue moving around for %s\0Continue moving around for %s': '%s daha hareket edin',
        '%s left in your break\0%s left in your break': 'Molanın bitmesine %s kaldı', 'There is %s remaining in your break\0There are %s remaining in your break': 'Molanın bitmesine %s kaldı',
        'Movement Break Soon': 'Hareket Molası Yakında', 'Movement Break in Progress': 'Hareket Molası Sürüyor', 'Time for a Movement Break': 'Hareket Molası Zamanı',
        'Sorry, that didn’t work. Please try again.': 'Olmadı. Lütfen yeniden deneyin.',
        'Some applications are busy or have unsaved work': 'Bazı uygulamalar meşgul ya da kaydedilmemiş çalışmalar var',
        'You will be logged out automatically in %d second\0You will be logged out automatically in %d seconds': 'Oturumunuz %d saniye içinde otomatik olarak kapatılacak.',
        '%s will be logged out automatically in %d second\0%s will be logged out automatically in %d seconds': '%s oturumu %d saniye içinde otomatik olarak kapatılacak.',
        'The system will power off automatically in %d second\0The system will power off automatically in %d seconds': 'Bilgisayar %d saniye içinde otomatik olarak kapanacak.',
        'The system will restart automatically in %d second\0The system will restart automatically in %d seconds': 'Bilgisayar %d saniye içinde otomatik olarak yeniden başlayacak.',
        'The system will automatically restart and install updates in %d second\0The system will automatically restart and install updates in %d seconds': 'Bilgisayar %d saniye içinde yeniden başlayacak ve güncellemeleri yükleyecek.',
        'Settings changes will revert in %d second\0Settings changes will revert in %d seconds': 'Ayarlar %d saniye içinde eski hâline dönecek',
        'You may choose to wait a short while for it to continue or force the app to quit entirely': 'Biraz bekleyebilir ya da uygulamayı çıkmaya zorlayabilirsiniz.',
        'button\x04Install & Power Off': 'Yükle ve Kapat', 'button\x04Restart & Install': 'Yeniden Başlat ve Yükle',
        'title\x04Install Updates & Power Off': 'Güncellemeleri Yükle ve Kapat', 'title\x04Install Updates & Restart': 'Güncellemeleri Yükle ve Yeniden Başlat',
        'title\x04Restart & Install Updates': 'Yeniden Başlat ve Güncellemeleri Yükle', 'checkbox\x04Install pending software updates': 'Bekleyen yazılım güncellemelerini yükle',
        'checkbox\x04Power off after updates are installed': 'Güncellemeler yüklendikten sonra sistemi kapat', 'Install': 'Yükle',
        'power off;poweroff;shutdown;halt;stop': 'sistemi kapat;gücü kapat;bilgisayarı kapat;kapat;durdur;shutdown',
        'Go Online for Weather Information': 'Hava Durumu İçin İnternete Bağlanın',
    },
    'gnome-control-center-2.0': {
        'Input': 'Giriş', 'Output': 'Çıkış', 'Input Device': 'Giriş Aygıtı', 'Output Device': 'Çıkış Aygıtı', '_Input Device': '_Giriş Aygıtı', '_Output Device': '_Çıkış Aygıtı',
        'Input Volume': 'Giriş Sesi', 'Output Volume': 'Çıkış Sesi', 'I_nput Volume': '_Giriş Sesi', 'O_utput Volume': '_Çıkış Sesi',
        'No Input Devices': 'Giriş Aygıtı Yok', 'No Output Devices': 'Çıkış Aygıtı Yok',
        'Style': 'Tema', 'Automatic Screen _Blank': 'Ekranı Otomatik K_arart',
        'Some settings are locked': 'Bazı ayarlar kilitli', 'Error — some settings cannot be unlocked': 'Hata: Bazı ayarların kilidi açılamadı',
        'Some settings are being managed by the Parental Controls app': 'Bazı ayarları Ebeveyn Denetimleri uygulaması yönetiyor',
        'Search': 'Ara', 'File and link types that are opened by the app': 'Uygulamanın açtığı dosya ve bağlantı türleri',
        'Mute': 'Sesi Kapat', 'Teal': 'Turkuaz', 'Slate': 'Arduvaz', 'Password mode\x04None': 'Yok', 'About Device Security': 'Aygıt Güvenliği Hakkında',
        'Wellbeing': 'Dijital Denge', 'Lock screen': 'Ekranı kilitle', '_Blank Screen Delay': 'Ekran Karartma _Gecikmesi',
        'Media player': 'Medya oynatıcı', 'Launch media player': 'Medya oynatıcıyı aç', 'Launch calculator': 'Hesap makinesini aç', 'Launch email client': 'E-posta uygulamasını aç',
        'Launch help browser': 'Yardımı aç', 'Launch web browser': 'Web tarayıcıyı aç', 'Med_ia Autostart': '_Medyayı Otomatik Başlat',
        'GNOME needs your help. Please donate today.': 'GNOME’un desteğinize ihtiyacı var. Bugün bağış yapabilirsiniz.', 'Great password!': 'Çok iyi bir parola!',
        'Operating System Build': 'İşletim Sistemi Yapımı', 'Home folder': 'Ana klasör', 'Screen Edges': 'Ekran Kenarları',
        '_Extend Outside Screen Edges': 'Ekran Kenarlarının Dışına _Taşır',
        'Offline — unable to connect accounts': 'Çevrimdışı: hesaplara bağlanılamıyor', 'Wi-Fi Hotspot Active': 'Wi-Fi Erişim Noktası Etkin',
        '4G, 5G (Preferred)': '4G, 5G (Tercih Edilen)', 'abbreviated weekday name for Thursday\x04T': 'Pe',
        'Turn off to use Wi-Fi': 'Wi-Fi kullanmak için kapatın', 'Turn on to use Wi-Fi': 'Wi-Fi kullanmak için açın',
        'Password could not be changed': 'Parola değiştirilemedi', '_Reduced Motion': 'Hareketi _Azalt', 'Motion Threshold': 'Hareket Eşiği',
    },
    'gnome-text-editor': {'Discard Changes to “%s”?': '“%s” Belgesindeki Değişiklikler Silinsin mi?', 'Automatically check spelling': 'Yazımı otomatik olarak denetle'},
    'gnome-calculator': {'shortcuts dialog\x04Enter Numbers in Scientific Format': 'Sayıları Bilimsel Biçimde Gir'},
    'gnome-software': {'Disable Repository?': 'Depo Devre Dışı Bırakılsın mı?', 'MODE': 'MOD', 'Go online to check for updates': 'Güncellemeleri denetlemek için internete bağlanın'},
    'ptyxis': {'Many behaviors of the terminal may be tweaked to user preference': 'Terminalin birçok davranışı tercihinize göre değiştirilebilir'},
    'gtk40': {'_All Pages': '_Tüm Sayfalar'},
    'gnome-settings-daemon': {'Suspending soon because of inactivity': 'Etkinlik olmadığı için bilgisayar birazdan uyuyacak'},
    'nautilus': {
        '_Redo Trash': 'Çöp Sepeti’ne Taşımayı _Yinele', '_Undo Trash': 'Çöp Sepeti’ne Taşımayı _Geri Al', 'Last _Trashed': '_Son Silinen',
        'Recent': 'Son Kullanılanlar', 'Oops! Something went wrong.': 'Bir sorun oluştu.', 'Close current view': 'Geçerli görünümü kapat',
        'Search will be slower and will not include file contents for some folders': 'Arama daha yavaş olabilir ve bazı klasörlerde dosya içerikleri aranmaz',
        'Some subfolders will not be included in search results': 'Bazı alt klasörler arama sonuçlarında yer almaz',
        'Season Number': 'Sezon Numarası', 'Grid View': 'Izgara Görünümü', 'Link': 'Bağlantı', 'P_roperties': '_Bilgi Ver', 'Properties': 'Bilgi',
        'Illustration': 'Çizim', 'Program': 'Program', 'Container': 'Kapsayıcı', 'Search': 'Ara',
    },
    'gnome-font-viewer': {'Named Styles': 'Adlandırılmış Stiller', 'Style': 'Stil'},
    'xdg-user-dirs-gtk': {
        'Update standard folders to current language?': 'Standart klasör adları yeni dile çevrilsin mi?', 'Current folder name': 'Şimdiki klasör adı',
        'You have logged in in a new language. You can automatically update the names of some standard folders in your home folder to match this language. The update would change the following folders:':
            'Yeni bir dille oturum açtınız. Ana klasörünüzdeki bazı standart klasörlerin adları bu dile çevrilebilir. Şu klasörlerin adı değişir:',
        'Note that existing content will not be moved.': 'Klasörlerin içindekiler taşınmaz.', '_Don\'t ask me this again': 'Bunu bir daha _sorma',
    },
}
ENGLISH = {
    'gnome-shell': {
        '%A %B %-d': '%A, %B %-d',
        'Dark Style': 'Dark Mode', 'Suspend': 'Sleep', 'search-result\x04Suspend': 'Sleep', 'Power Off…': 'Shut Down…', 'Power Off Menu': 'Shut Down Menu',
        'button\x04Power Off': 'Shut Down', 'title\x04Power Off': 'Shut Down', 'search-result\x04Power Off': 'Shut Down', 'Pin to Dash': 'Keep in Dock', 'Unpin': 'Remove from Dock',
        '%s Pinned to Dash': '%s Added to Dock', '%s Unpinned From Dash': '%s Removed from Dock', 'Dash': 'Dock', 'Wi–Fi': 'Wi-Fi', 'Wired Connections': 'Ethernet',
        'button\x04Install & Power Off': 'Install and Shut Down', 'title\x04Install Updates & Power Off': 'Install Updates and Shut Down', 'button\x04Restart & Install': 'Restart and Install',
        'title\x04Install Updates & Restart': 'Install Updates and Restart', 'title\x04Restart & Install Updates': 'Restart and Install Updates',
        'checkbox\x04Power off after updates are installed': 'Shut down after updates are installed',
        'The system will power off automatically in %d second\0The system will power off automatically in %d seconds': 'Your computer will shut down automatically in %d second.\0Your computer will shut down automatically in %d seconds.',
        'The system will restart automatically in %d second\0The system will restart automatically in %d seconds': 'Your computer will restart automatically in %d second.\0Your computer will restart automatically in %d seconds.',
        'You will be logged out automatically in %d second\0You will be logged out automatically in %d seconds': 'You will be logged out automatically in %d second.\0You will be logged out automatically in %d seconds.',
    },
    'gnome-control-center-2.0': {'Automatic Suspend': 'Automatic Sleep', 'Suspend': 'Sleep', 'Power Off': 'Shut Down', 'Style': 'Appearance'},
    'gnome-text-editor': {'Dark Style': 'Dark Mode', 'Dark style': 'Dark mode', 'Light Style': 'Light Mode', 'Light style': 'Light mode', 'Follow System Style': 'Follow System', 'Follow system style': 'Follow system'},
    'ptyxis': {'Dark Style': 'Dark Mode', 'Dark style': 'Dark mode', 'Light Style': 'Light Mode', 'Light style': 'Light mode', 'Follow System Style': 'Follow System', 'Follow system style': 'Follow system'},
}

# of the login of enterprises and without a question, which PharOS does not have
GONE = re.compile('.*Enterprise Login|Automatic login opens|Automatic Login$|Cannot automatically join')
L = 'a-zçğıöşüâîû'
KIP = {'': 'mod', 'i': 'modu', 'ini': 'modunu', 'inde': 'modunda', 'inden': 'modundan', 'ine': 'moduna', 'inin': 'modunun', 'in': 'modun', 'e': 'moda', 'te': 'modda',
       'ten': 'moddan', 'ler': 'modlar', 'leri': 'modları', 'lerini': 'modlarını', 'lerinde': 'modlarında', 'idir': 'modudur', 'li': 'modlu'}
TRASH = {'': '', 'ü': '’ni', 'e': '’ne', 'teki': '’ndeki', 'te': '’nde', 'ten': '’nden', 'ün': '’nin', 'ünü': '’ni', 'ü boşalt': '’ni Boşalt'}


def like(old, new):
    """new, written with a capital if old was"""
    return ('İ' if new[0] == 'i' else new[0].upper()) + new[1:] if old[:1].isupper() else new


def words(pattern, new, text):
    """Replaces a word; an underscore inside it (the key of a menu item) goes to its front."""
    p = ''.join(c + '_?' for c in pattern)
    def swap(m):
        rest = m.group(2)
        out = new(rest) if callable(new) else new + rest
        if out is None:
            return m.group(0)
        old = m.group(1).replace('_', '')
        return ('_' if '_' in m.group(0) else '') + like(old, out)
    return re.sub(rf'(?<![{L}A-ZÇĞİÖŞÜ])(_?{p})([{L}]*)', swap, text, flags=re.I)


def better(en, tr, domain):
    t = tr
    en = en.replace('_', '')
    if re.search('Automatic|Auto', en, re.I):
        # "Automatic Login" is an adjective, "log in automatically" is not
        adverb = re.search('automatically', en, re.I)
        def auto(m):
            u, word, after = '_' if '_' in m.group(0) else '', m.group(0).replace('_', ''), m.string[m.end():]
            o = like(word, 'otomatik')
            if not adverb or not after:
                return u + o
            return u + o + (' Olarak' if word[0].isupper() and re.match(r' _?[A-ZÇĞİÖŞÜ]', after) else ' olarak')
        t = re.sub('_?K_?e_?ndiliğinden', auto, t, flags=re.I)
    t = words('biçem', lambda r: 'stil' + r, t)
    t = words('uçbirim', lambda r: 'terminal' + r, t)
    t = words('kimi', lambda r: 'bazı' if not r else None, t) if re.search(r'\b[Ss]ome\b|certain', en) else t
    t = words('öntanımlı', lambda r: {'': 'varsayılan', 'ya': 'varsayılana', 'yı': 'varsayılanı', 'sı': 'varsayılanı', 'lar': 'varsayılanlar', 'ları': 'varsayılanları',
                                       'lara': 'varsayılanlara', 'dır': 'varsayılandır'}.get(r), t)
    t = words('yeğlenen', 'tercih edilen', t).replace('(Tercih edilen)', '(Tercih Edilen)')
    t = re.sub(r'(Tercih) edilen(?= [A-ZÇĞİÖŞÜ])', r'\1 Edilen', t)
    t = words('başarım', lambda r: {'': 'performans', 'ı': 'performansı', 'ını': 'performansını', 'lı': 'performanslı', 'a': 'performansa'}.get(r), t) if re.search('perform', en, re.I) else t
    if re.search(r'\bmode', en, re.I):
        t = words('kip', lambda r: KIP.get(r), t)
    t = re.sub(r'([Çç])evrim ([İi])çi', lambda m: m[1] + 'evrimiçi', t)
    t = re.sub(r'([Çç])evrim ([Dd])ışı', lambda m: m[1] + 'evrimdışı', t)
    t = t.replace('kağıd', 'kâğıd').replace('Kağıd', 'Kâğıd').replace('kağıt', 'kâğıt').replace('Kağıt', 'Kâğıt').replace('K_ağıt', '_Kâğıt').replace('Ka_ğıt', '_Kâğıt')
    t = re.sub(r'(?<=[a-zçğıöşü]) M([ıiuü])(?=\?)', r' m\1', t)
    # "Ev klasörü" is a compound, "ana klasör" is not: the ending goes
    t = re.sub(rf'(?<![{L}])([Ee])v ([Kk]lasör)(ünü|üne|ündeki|ü)?(?![{L}])',
               lambda m: {'E': 'Ana ', 'e': 'ana '}[m[1]] + m[2] + {'ünü': 'ü', 'üne': 'e', 'ündeki': 'deki'}.get(m[3], ''), t)
    t = re.sub(rf'(?<![{L}])([Ee])v ([Kk]lasör)', lambda m: {'E': 'Ana ', 'e': 'ana '}[m[1]] + m[2], t)
    t = re.sub(r'([Gg]üç) (_?)([Tt])utumu?(?![' + L + '])', lambda m: f'{m[1]} {m[2]}{m[3]}asarrufu', t)
    if re.search(r'\bcontrast', en, re.I):
        t = words('karşıtlı', lambda r: {'k': 'kontrast', 'ğı': 'kontrastı'}.get(r), t)
    if re.search('Wi.Fi', en):
        t = re.sub(r'(_?)[Kk]ablosuz [Aa]ğ(ı|lar|ları|larına)?\b(?=[ .]|$)', lambda m: m[1] + 'Wi-Fi ' + ('A' if 'Ağ' in m[0] else 'a') + 'ğ' + {'lar': 'ları'}.get(m[2], m[2] or 'ı'), t)
        t = re.sub(r'(_?)[Kk]ablosuz(?! [Aa]ygıt)', r'\1Wi-Fi', t)
    if domain in ('nautilus', 'gnome-control-center-2.0', 'loupe', 'gtk30', 'gtk40') and re.search('Trash', en, re.I) and 'epeti' not in t:
        t = re.sub(r'(?<![' + L + r'])([Çç]ö(_?)p)( [Kk]utusu)?[’ʼ]?(ü|e|teki|te|ten|ün|ünü)?(?![' + L + '])',
                   lambda m: (m[2] or '') + 'Çöp Sepeti' + TRASH[m[4] or ''], t)
    t = t.replace('aygıtt başla', 'aygıt başla').replace('Wi-Fi bağlantı kullan', 'Wi-Fi kullan')
    t = t.replace('askıya almanın', 'uykunun').replace('askıya alma özelliğinin', 'uyku özelliğinin') if 'automatic suspend' in en else t
    for old, new in {
        'Kullanıcıca': 'Kullanıcı tarafından', 'kullanıcıca': 'kullanıcı tarafından', 'yöneticice': 'bir yönetici tarafından', 'insanlarca': 'kişiler tarafından',
        'sağlayıcıca': 'sağlayıcı tarafından', 'Donanımca': 'Donanım tarafından', 'süreççe': 'işlem tarafından', 'Düzenleyicice': 'Düzenleyici tarafından', 'üreticice': 'üretici tarafından',
        'Üreticice': 'Üretici tarafından', 'sistemce': 'sistem tarafından', 'uygulamaca': 'uygulama tarafından', 'devinim': 'hareket', 'Devinim': 'Hareket',
        'yitirilecek': 'kaybolacak', 'yitirilebilir': 'kaybolabilir', 'yitirmemeye': 'kaybetmemeye', 'yitirildi': 'kesildi', 'yitimine': 'kaybına', 'olanaksız': 'mümkün değil',
        **({'Niteliği': 'Kalitesi', 'niteliği': 'kalitesi', 'nitelik': 'kalite', 'nitelikli': 'kaliteli'} if 'quality' in en.lower() else {}),
        'hata sınama için': 'hata testi için', 'Sınama': 'Test', 'sınama': 'test', 'Sına': 'Test Et', 'sına': 'test et', 'sınamalarını': 'testlerini', 'Sınaması': 'Testi', 'sınaması': 'testi',
    }.items():
        t = re.sub(rf'(?<![{L}]){old}(?![{L}])', new, t)
    return t


def load(path):
    b = open(path, 'rb').read()
    magic, _, n, o, t = struct.unpack('<5I', b[:20])
    assert magic == 0x950412de, path
    out = {}
    for i in range(n):
        (l, a), (k, c) = struct.unpack_from('<2I', b, o + 8 * i), struct.unpack_from('<2I', b, t + 8 * i)
        out[b[a:a + l].decode()] = b[c:c + k].decode()
    return out


SPEC = re.compile(r'%(?:\d+\$)?[-+ #0\'I]*[\d*]*(?:\.[\d*]+)?(?:hh?|ll?|j|z|t|L)?[a-zA-Z%]')
def specs(s):
    return sorted(re.sub(r'\d+\$', '', x) for x in SPEC.findall(s))


def quote(key, s):
    s = s.replace('\\', '\\\\').replace('"', '\\"').replace('\t', '\\t')
    parts = s.split('\n')
    return key + ' ' + '\n'.join(f'"{p}\\n"' for p in parts[:-1]) + ('\n' if len(parts) > 1 else '') + (f'"{parts[-1]}"' if parts[-1] or len(parts) == 1 else '')


def write(name, lang, plural, texts):
    out = ['# Written by generate.py. Change the words there.', 'msgid ""', 'msgstr ""', '"Project-Id-Version: PharOS\\n"', f'"Language: {lang}\\n"',
           '"Content-Type: text/plain; charset=UTF-8\\n"', '"Content-Transfer-Encoding: 8bit\\n"', f'"Plural-Forms: {plural}\\n"', '']
    for k, v in sorted(texts.items()):
        ctx, _, ids = k.rpartition('\x04')
        ids = ids.split('\0')
        if '%' in k:
            out.append('#, no-c-format' if not specs(k) else '#, c-format' if all(re.fullmatch(r'%(l?[duxs]|%)', s) for s in SPEC.findall(k + v)) else '#')
        if ctx:
            out.append(quote('msgctxt', ctx))
        out.append(quote('msgid', ids[0]))
        if len(ids) > 1:
            forms = v.split('\0')
            out += [quote('msgid_plural', ids[1])] + [quote(f'msgstr[{i}]', forms[min(i, len(forms) - 1)]) for i in range(int(plural[len('nplurals=')]))]
        else:
            out.append(quote('msgstr', v))
        out.append('')
    open(os.path.join(HERE, name), 'w').write('\n'.join(out))


def main(folder):
    for old in os.listdir(HERE):
        if old.endswith('.po'):
            os.unlink(os.path.join(HERE, old))
    total = 0
    for d in DOMAINS:
        path = os.path.join(folder, d + '.mo')
        if not os.path.exists(path):
            print('not installed, left out:', d)
            continue
        all_texts, changed = load(path), {}
        nplurals = re.search(r'nplurals=\d.*', all_texts[''])
        for k, v in all_texts.items():
            if not k or k.endswith('translator-credits'):
                continue
            plain = k.rpartition('\x04')[2].replace('_', '')
            if GONE.match(plain):
                continue
            new = EXACT.get(d, {}).get(k)
            if new is None and plain in COMMON:
                key = k.rpartition('\x04')[2]
                new = ('_' if '_' in key else '') + COMMON[plain]
            if new is None:
                # lists of search words keep the old ones: people look for those too
                new = v if re.search(r';.*;', k) else better(k, v, d)
            if '\0' in v and '\0' not in new:
                new = '\0'.join([new] * (v.count('\0') + 1))
            if new != v:
                if specs(new.split('\0')[0]) != specs(v.split('\0')[0]):
                    raise SystemExit(f'{d}: placeholders differ: {k!r}: {new!r}')
                changed[k] = new
        for k in EXACT.get(d, {}):
            if k not in all_texts:
                print(f'{d}: no such text any more: {k!r}')
        if changed:
            write(d + '.tr.po', 'tr', nplurals[0].strip(), changed)
            total += len(changed)
        if d in ENGLISH:
            for k in [k for k in ENGLISH[d] if k not in all_texts]:
                print(f'{d}: no such English text: {k!r}')
            write(d + '.en_US.po', 'en_US', 'nplurals=2; plural=(n != 1);', {k: v for k, v in ENGLISH[d].items() if k in all_texts})
    print(total, 'Turkish texts')
    arabic, used = 0, set()
    for d in ('gnome-control-center-2.0', 'gnome-shell', 'nautilus'):
        need, have = load(os.path.join(folder, d + '.mo')), load(os.path.join(folder, '../../ar/LC_MESSAGES', d + '.mo'))
        texts = {}
        for k in need:
            plain = k.rpartition('\x04')[2].replace('_', '').replace('&amp;', '&')
            word = k if k in ARABIC else plain
            if k and k not in have and word in ARABIC:
                texts[k] = ARABIC[word]
                used.add(word)
        write(d + '.ar.po', 'ar', 'nplurals=6; plural=(n==0 ? 0 : n==1 ? 1 : n==2 ? 2 : n%100>=3 && n%100<=10 ? 3 : n%100>=11 ? 4 : 5);', texts)
        arabic += len(texts)
    print(arabic, 'Arabic texts; not needed:', sorted(set(ARABIC) - used))


if __name__ == '__main__':
    main(sys.argv[1])
