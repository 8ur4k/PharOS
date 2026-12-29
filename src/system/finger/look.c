/* Lets whoever sets up a fingerprint see it. A library inside fprintd (LD_PRELOAD in 90-pharos.conf): fprintd only tells
 * that a touch was good. Readers that give a picture to the computer have one of every touch, and it is sent here right
 * before that word, as the signal "Picture" of the same object, to the one program that has claimed the reader and to
 * nobody else. Most new readers keep the picture in their chip; then nothing is sent. Nothing is ever written.
 *
 * It also tells whose finger it was when fprintd refuses one that is known already, as the signal "Known" (ss): the account
 * and the finger, by the name it was given.
 *
 * Picture (uuday): width, height, points in a millimetre, a byte for each point: 0 = the finger was not there,
 * 1 = valley to 255 = ridge, the same strength everywhere, however hard the finger pressed. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

typedef void *W;
typedef void (*Progress)(W device, int stages, W print, void *data, void *error);
typedef void (*Destroy)(void *);
extern int fp_print_get_finger(W); extern const char *fp_print_get_username(W);
extern W fp_print_get_image(W); extern unsigned fp_image_get_width(W), fp_image_get_height(W); extern double fp_image_get_ppmm(W);
extern const unsigned char *fp_image_get_data(W, unsigned long *);
extern const char *g_dbus_method_invocation_get_method_name(W), *g_dbus_method_invocation_get_sender(W);
extern void *g_variant_new(const char *, ...), *g_variant_new_fixed_array(const void *, const void *, unsigned long, unsigned long), *g_variant_ref_sink(void *);
extern void g_variant_unref(void *);

static void *picture, *known;   /* of the last touch, until they are told */
static char *to;        /* who sets up a finger, its unique name on the bus */

enum { LEAST = 40 };   /* less is only noise */
static double square(double v) { return v * v; }
/* what a sum says of the square around a point, as far as it lies in the picture */
static double within(const double *sum, unsigned w, unsigned h, unsigned x, unsigned y, unsigned reach) {
    const unsigned long l = x > reach ? x - reach : 0, r = x + reach < w ? x + reach + 1 : w;
    const unsigned long t = (y > reach ? y - reach : 0) * (w + 1ul), b = (y + reach < h ? y + reach + 1 : h) * (w + 1ul);
    return (sum[b + r] - sum[b + l] - sum[t + r] + sum[t + l]) / ((r - l) * ((b - t) / (w + 1ul)));
}
static void take(W image) {
    unsigned long n = 0;
    const unsigned w = fp_image_get_width(image), h = fp_image_get_height(image), across = w + 1;
    const unsigned char *raw = fp_image_get_data(image, &n);
    double fine = fp_image_get_ppmm(image), all = 0, least;
    unsigned long count = 0;
    double *sum, *squares, *beside;     /* of everything above and before a point */
    unsigned char *out;
    if (fine <= 0) fine = 500 / 25.4;   /* the reader does not say; what libfprint then assumes too */
    if (!raw || n < (unsigned long)w * h) return;
    const unsigned reach = fine * 0.55 + 1;   /* a ridge and a valley to each side */
    sum = calloc((unsigned long)across * (h + 1), sizeof *sum);
    squares = calloc((unsigned long)across * (h + 1), sizeof *squares);
    beside = calloc((unsigned long)across * (h + 1), sizeof *beside);
    out = calloc(w, h);
    if (sum && squares && beside && out) {
        for (unsigned y = 0; y < h; y++) for (unsigned x = 0; x < w; x++) {
            const double v = raw[y * w + x];
            const unsigned long i = (y + 1ul) * across + x + 1;
            sum[i] = v + sum[i - 1] + sum[i - across] - sum[i - across - 1];
            squares[i] = v * v + squares[i - 1] + squares[i - across] - squares[i - across - 1];
        }
        for (unsigned long i = 0; i < (unsigned long)w * h; i++) {
            const double v = within(squares, w, h, i % w, i / w, reach) - square(within(sum, w, h, i % w, i / w, reach));
            if (v > LEAST) { all += v; count++; }
        }
        least = count && all / count / 10 > LEAST ? all / count / 10 : LEAST;
        /* The finger is where light and dark differ. At its rim the empty ground takes part in that, so only what lies well
         * inside counts: "beside" is the sum of the places that do not belong to it. */
        for (unsigned y = 0; y < h; y++) for (unsigned x = 0; x < w; x++) {
            const double v = within(squares, w, h, x, y, reach) - square(within(sum, w, h, x, y, reach));
            const unsigned long i = (y + 1ul) * across + x + 1;
            beside[i] = (v < least) + beside[i - 1] + beside[i - across] - beside[i - across - 1];
        }
        for (unsigned y = 0; y < h; y++) for (unsigned x = 0; x < w; x++) {
            const double mean = within(sum, w, h, x, y, reach);
            double v = within(squares, w, h, x, y, reach) - mean * mean;
            if (within(beside, w, h, x, y, 2 * reach) > 0.03) continue;     /* a scar or a dry spot may be */
            v = 128 + 80 * (mean - raw[y * w + x]) / sqrt(v);
            out[y * w + x] = v < 1 ? 1 : v > 255 ? 255 : v;
        }
        if (picture) g_variant_unref(picture);
        picture = g_variant_ref_sink(g_variant_new("(uud@ay)", w, h, fine, g_variant_new_fixed_array("y", out, (unsigned long)w * h, 1)));
        memset(out, 0, (unsigned long)w * h);
        memset(sum, 0, (unsigned long)across * (h + 1) * sizeof *sum);
        memset(squares, 0, (unsigned long)across * (h + 1) * sizeof *squares);
    }
    free(sum); free(squares); free(beside); free(out);
}

typedef struct { Progress say; void *data; Destroy gone; } Told;
static void progress(W device, int stages, W print, void *data, void *error) {
    const Told *t = data;
    W image = to && print && !error ? fp_print_get_image(print) : NULL;
    if (image) take(image);
    t->say(device, stages, print, t->data, error);
}
static void gone(void *data) {
    Told *t = data;
    if (t->gone) t->gone(t->data);
    free(t);
}

/* ---- where fprintd passes by */
void fp_device_enroll(W device, W print, W cancel, Progress say, void *data, Destroy destroy, void *done, void *for_done) {
    static void (*real)(W, W, W, Progress, void *, Destroy, void *, void *);
    Told *t = malloc(sizeof *t);
    if (!real) real = (void (*)(W, W, W, Progress, void *, Destroy, void *, void *))dlsym(RTLD_NEXT, "fp_device_enroll");
    if (!t) { real(device, print, cancel, say, data, destroy, done, for_done); return; }
    *t = (Told){say, data, destroy};
    real(device, print, cancel, progress, t, gone, done, for_done);
}

/* the first touch: fprintd looks whether somebody has this finger already */
int fp_device_identify_finish(W device, W res, W *match, W *print, void **error) {
    static int (*real)(W, W, W *, W *, void **);
    int well;
    W image;
    if (!real) real = (int (*)(W, W, W *, W *, void **))dlsym(RTLD_NEXT, "fp_device_identify_finish");
    well = real(device, res, match, print, error);
    if (well && to && match && *match) {
        static const char *const names[] = {"", "left-thumb", "left-index-finger", "left-middle-finger", "left-ring-finger", "left-little-finger",
            "right-thumb", "right-index-finger", "right-middle-finger", "right-ring-finger", "right-little-finger"};
        const int finger = fp_print_get_finger(*match);
        const char *user = fp_print_get_username(*match);
        if (known) g_variant_unref(known);
        known = g_variant_ref_sink(g_variant_new("(ss)", user ? user : "", finger > 0 && finger <= 10 ? names[finger] : ""));
    }
    if (well && to && print && *print && (image = fp_print_get_image(*print))) take(image);
    return well;
}

/* fprintd says yes only to the one that has claimed the reader */
void g_dbus_method_invocation_return_value(W call, void *what) {
    static void (*real)(W, void *);
    const char *name = g_dbus_method_invocation_get_method_name(call);
    if (!real) real = (void (*)(W, void *))dlsym(RTLD_NEXT, "g_dbus_method_invocation_return_value");
    if (!strcmp(name, "EnrollStart") || !strcmp(name, "VerifyStart")) {
        free(to);
        to = *name == 'E' ? strdup(g_dbus_method_invocation_get_sender(call)) : NULL;
    }
    real(call, what);
}

int g_dbus_connection_emit_signal(W bus, const char *whom, const char *path, const char *face, const char *name, void *what, void **error) {
    static int (*real)(W, const char *, const char *, const char *, const char *, void *, void **);
    if (!real) real = (int (*)(W, const char *, const char *, const char *, const char *, void *, void **))dlsym(RTLD_NEXT, "g_dbus_connection_emit_signal");
    if (!strcmp(name, "EnrollStatus")) {
        if (to && picture) real(bus, to, path, face, "Picture", picture, NULL);
        if (to && known) real(bus, to, path, face, "Known", known, NULL);
        if (picture) g_variant_unref(picture);
        if (known) g_variant_unref(known);
        picture = known = NULL;
    }
    return real(bus, whom, path, face, name, what, error);
}
