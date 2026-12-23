#define main daemon_main
#include "../src/system/keys/pharos-keys.c"
#undef main
static const char *n(int c){static char b[8];switch(c){case KEY_LEFTCTRL:return"C";case KEY_LEFTMETA:return"M";case KEY_LEFTALT:return"A";case KEY_RIGHTALT:return"G";case KEY_LEFTSHIFT:return"S";case KEY_TAB:return"tab";case KEY_C:return"c";case KEY_Q:return"q";case KEY_W:return"w";case KEY_LEFT:return"left";case KEY_HOME:return"home";case KEY_END:return"end";case KEY_BACKSPACE:return"bs";case KEY_UP:return"up";case KEY_ESC:return"esc";case KEY_4:return"4";case KEY_SPACE:return"space";case KEY_DELETE:return"del";case KEY_GRAVE:return"grave";case KEY_Z:return"z";case KEY_F:return"f";case KEY_U:return"u";}sprintf(b,"%d",c);return b;}
static void show(int fd){struct input_event e;while(read(fd,&e,sizeof e)==sizeof e)if(e.type==EV_KEY)printf("%s%s ",e.value?"+":"-",n(e.code));puts("");}
int main(void){int p[2];pipe(p);fcntl(p[0],F_SETFL,O_NONBLOCK);out=p[1];
#define T(name,...) do{printf("%-26s",name);int s[]={__VA_ARGS__};for(unsigned i=0;i<sizeof s/sizeof*s;i++)press(abs(s[i]),s[i]>0);show(p[0]);}while(0)
#define CM KEY_LEFTMETA
T("cmd c",CM,KEY_C,-KEY_C,-CM);T("cmd shift z",CM,KEY_LEFTSHIFT,KEY_Z,-KEY_Z,-KEY_LEFTSHIFT,-CM);
T("cmd tab tab left",CM,KEY_TAB,-KEY_TAB,KEY_TAB,-KEY_TAB,KEY_LEFT,-KEY_LEFT,-CM);T("cmd grave",CM,KEY_GRAVE,-KEY_GRAVE,-CM);
T("cmd space",CM,KEY_SPACE,-CM,-KEY_SPACE);T("cmd q",CM,KEY_Q,-KEY_Q,-CM);T("cmd w plain",CM,KEY_W,-KEY_W,-CM);focus='b';T("cmd w tabs",CM,KEY_W,-KEY_W,-CM);
focus='t';T("term cmd c",CM,KEY_C,-KEY_C,-CM);T("term ctrl c",KEY_LEFTCTRL,KEY_C,-KEY_C,-KEY_LEFTCTRL);T("term cmd bs",CM,KEY_BACKSPACE,-KEY_BACKSPACE,-CM);focus='p';
T("cmd shift left",KEY_LEFTSHIFT,CM,KEY_LEFT,-KEY_LEFT,-CM,-KEY_LEFTSHIFT);T("cmd bs",CM,KEY_BACKSPACE,-KEY_BACKSPACE,KEY_C,-KEY_C,-CM);
T("opt left",KEY_LEFTALT,KEY_LEFT,-KEY_LEFT,-KEY_LEFTALT);T("opt q",KEY_LEFTALT,KEY_Q,-KEY_Q,-KEY_LEFTALT);T("opt tab",KEY_LEFTALT,KEY_TAB,-KEY_TAB,-KEY_LEFTALT);
T("ctrl up",KEY_LEFTCTRL,KEY_UP,-KEY_UP,-KEY_LEFTCTRL);T("cmd opt esc",CM,KEY_LEFTALT,KEY_ESC,-KEY_ESC,-KEY_LEFTALT,-CM);T("cmd shift 4",CM,KEY_LEFTSHIFT,KEY_4,-KEY_4,-KEY_LEFTSHIFT,-CM);T("cmd ctrl f",CM,KEY_LEFTCTRL,KEY_F,-KEY_F,-CM,-KEY_LEFTCTRL);
focus='f';T("files cmd up",CM,KEY_UP,-KEY_UP,-CM);T("files cmd bs",CM,KEY_BACKSPACE,-KEY_BACKSPACE,-CM);focus='p';T("rollover",KEY_C,KEY_W,-KEY_C,-KEY_W);T("cmd late c",KEY_C,CM,-KEY_C,-CM);
puts("-- shortcuts told by the desktop: cmd k, opt cmd d, ctrl k; space is taken away");
{FILE*f=fopen(KEYS,"w");fprintf(f,"%d %d %d .",KEY_K*16+8,KEY_D*16+10,KEY_K*16+1);fclose(f);read_keys();}
T("cmd k",CM,KEY_K,-KEY_K,-CM);T("cmd space",CM,KEY_SPACE,-KEY_SPACE,-CM);T("opt cmd d",KEY_LEFTALT,CM,KEY_D,-KEY_D,-CM,-KEY_LEFTALT);T("cmd c",CM,KEY_C,-KEY_C,-CM);
{FILE*f=fopen(KEYS,"w");fprintf(f,"%d %d",KEY_C*16+8,KEY_C*16+9);fclose(f);read_keys();}T("cut off: cmd c",CM,KEY_C,-KEY_C,-CM);
focus='k';T("capture cmd shift c",CM,KEY_LEFTSHIFT,KEY_C,-KEY_C,-KEY_LEFTSHIFT,-CM);T("capture opt left",KEY_LEFTALT,KEY_LEFT,-KEY_LEFT,-KEY_LEFTALT);return emitted;}
