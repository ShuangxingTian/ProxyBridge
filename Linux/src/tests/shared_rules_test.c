// Verifies Linux/src/pb_rules.c directly against tests/shared_rule_cases.json
// (zero hand-maintained duplicate rule tables).
#include <arpa/inet.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "../pb_rules.h"

static int fails;
static int passed;

#define CHECK(name, cond) do { \
    if (!(cond)) { printf("FAIL shared/%s\n", name); fails++; } \
    else { passed++; } \
} while (0)

static void fill_addr(int *family, uint8_t out[16], const char *ip)
{
    memset(out, 0, 16);
    if (strchr(ip, ':')) {
        *family = AF_INET6;
        inet_pton(AF_INET6, ip, out);
    } else {
        *family = AF_INET;
        out[10] = 0xff;
        out[11] = 0xff;
        inet_pton(AF_INET, ip, out + 12);
    }
}

static char *read_entire_file(const char *path)
{
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    long sz = ftell(f);
    if (sz <= 0 || sz > (1 << 20)) { fclose(f); return NULL; }
    rewind(f);
    char *buf = malloc((size_t)sz + 1);
    if (!buf) { fclose(f); return NULL; }
    size_t n = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    if (n != (size_t)sz) { free(buf); return NULL; }
    buf[n] = '\0';
    return buf;
}

static const char *skip_ws(const char *p)
{
    while (*p && isspace((unsigned char)*p)) p++;
    return p;
}

static const char *find_key_in_object(const char *obj_start, const char *obj_end, const char *key)
{
    char needle[128];
    snprintf(needle, sizeof needle, "\"%s\"", key);
    size_t nlen = strlen(needle);
    int depth = 0;
    const char *p = obj_start;
    while (p < obj_end) {
        if (*p == '"') {
            if (depth == 1 && (size_t)(obj_end - p) >= nlen && strncmp(p, needle, nlen) == 0) {
                const char *after = skip_ws(p + nlen);
                if (after < obj_end && *after == ':') return skip_ws(after + 1);
            }
            p++;
            while (p < obj_end && *p != '"') {
                if (*p == '\\' && p + 1 < obj_end) p += 2;
                else p++;
            }
            if (p < obj_end) p++;
            continue;
        }
        if (*p == '{' || *p == '[') depth++;
        else if (*p == '}' || *p == ']') depth--;
        p++;
    }
    return NULL;
}

static int parse_json_string(const char *p, char *out, size_t cap)
{
    if (!p || *p != '"') return -1;
    p++;
    size_t i = 0;
    while (*p && *p != '"') {
        char c = *p++;
        if (c == '\\' && *p) c = *p++;
        if (i + 1 < cap) out[i++] = c;
    }
    out[i] = '\0';
    return *p == '"' ? 0 : -1;
}

static int parse_json_bool(const char *p, int *out)
{
    if (!p) return -1;
    if (strncmp(p, "true", 4) == 0) { *out = 1; return 0; }
    if (strncmp(p, "false", 5) == 0) { *out = 0; return 0; }
    return -1;
}

static int parse_json_int(const char *p, int *out)
{
    if (!p || !isdigit((unsigned char)*p)) return -1;
    int v = 0;
    while (isdigit((unsigned char)*p)) { v = v * 10 + (*p - '0'); p++; }
    *out = v;
    return 0;
}

static int parse_first_string_in_array(const char *p, char *out, size_t cap)
{
    if (!p || *p != '[') return -1;
    p = skip_ws(p + 1);
    if (*p == ']') return 0;
    return parse_json_string(p, out, cap) == 0 ? 1 : -1;
}

static const char *match_brace(const char *open, char open_ch, char close_ch)
{
    int depth = 0;
    const char *p = open;
    while (*p) {
        if (*p == '"') {
            p++;
            while (*p && *p != '"') {
                if (*p == '\\' && p[1]) p += 2;
                else p++;
            }
            if (*p) p++;
            continue;
        }
        if (*p == open_ch) depth++;
        else if (*p == close_ch) {
            depth--;
            if (depth == 0) return p;
        }
        p++;
    }
    return NULL;
}

static RuleAction action_from_str(const char *s)
{
    if (strcmp(s, "DIRECT") == 0) return RULE_ACTION_DIRECT;
    if (strcmp(s, "BLOCK") == 0) return RULE_ACTION_BLOCK;
    return RULE_ACTION_PROXY;
}

static RuleProtocol proto_from_str(const char *s)
{
    if (strcmp(s, "TCP") == 0) return RULE_PROTOCOL_TCP;
    if (strcmp(s, "UDP") == 0) return RULE_PROTOCOL_UDP;
    return RULE_PROTOCOL_BOTH;
}

static void run_match_cases(const char *json)
{
    const char *arr = find_key_in_object(json, json + strlen(json), "matchCases");
    CHECK("matchCases_present", arr && *arr == '[');
    if (!arr || *arr != '[') return;
    const char *arr_end = match_brace(arr, '[', ']');
    CHECK("matchCases_balanced", arr_end != NULL);
    if (!arr_end) return;

    int count = 0;
    const char *p = arr + 1;
    while (p < arr_end) {
        p = skip_ws(p);
        if (p >= arr_end || *p == ']') break;
        if (*p == ',') { p++; continue; }
        if (*p != '{') break;
        const char *obj_end = match_brace(p, '{', '}');
        if (!obj_end) break;

        char id[64] = "", pattern[256] = "*", ip[64] = "", ports[64] = "*", domain[256] = "";
        int port = 80, expect = 0, linux_expect = 0, reject_parse = 0, has_domain = 0;
        parse_json_string(find_key_in_object(p, obj_end + 1, "id"), id, sizeof id);
        parse_json_string(find_key_in_object(p, obj_end + 1, "pattern"), pattern, sizeof pattern);
        parse_json_string(find_key_in_object(p, obj_end + 1, "ip"), ip, sizeof ip);
        parse_json_string(find_key_in_object(p, obj_end + 1, "ports"), ports, sizeof ports);
        parse_json_int(find_key_in_object(p, obj_end + 1, "port"), &port);
        parse_json_bool(find_key_in_object(p, obj_end + 1, "expect"), &expect);
        if (parse_json_bool(find_key_in_object(p, obj_end + 1, "linuxExpect"), &linux_expect) == 0) {
            expect = linux_expect;
        }
        parse_json_bool(find_key_in_object(p, obj_end + 1, "linuxRejectParse"), &reject_parse);
        has_domain = parse_first_string_in_array(find_key_in_object(p, obj_end + 1, "domains"), domain, sizeof domain);

        struct pb_rule r;
        char err[128];
        bool ok = pb_rule_parse(&r, "*", pattern, ports, err, sizeof err);
        if (reject_parse) {
            CHECK(id, !ok);
        } else {
            CHECK(id, ok);
            if (ok) {
                int fam = AF_INET;
                uint8_t addr[16];
                fill_addr(&fam, addr, ip);
                const char *doms[1] = { domain };
                bool matched = pb_rule_match_dest(&r, fam, addr, (uint16_t)port,
                                                  has_domain == 1 ? doms : NULL, has_domain == 1 ? 1 : 0);
                CHECK(id, matched == (expect != 0));
                pb_rule_free(&r);
            }
        }
        count++;
        p = obj_end + 1;
    }
    CHECK("matchCases_non_empty", count > 0);
}

static void run_priority_cases(const char *json)
{
    const char *arr = find_key_in_object(json, json + strlen(json), "priorityCases");
    CHECK("priorityCases_present", arr && *arr == '[');
    if (!arr || *arr != '[') return;
    const char *arr_end = match_brace(arr, '[', ']');
    CHECK("priorityCases_balanced", arr_end != NULL);
    if (!arr_end) return;

    int count = 0;
    const char *p = arr + 1;
    while (p < arr_end) {
        p = skip_ws(p);
        if (p >= arr_end || *p == ']') break;
        if (*p == ',') { p++; continue; }
        if (*p != '{') break;
        const char *obj_end = match_brace(p, '{', '}');
        if (!obj_end) break;

        char id[64] = "", expect_action[32] = "";
        int expect_rule = 0;
        parse_json_string(find_key_in_object(p, obj_end + 1, "id"), id, sizeof id);
        parse_json_int(find_key_in_object(p, obj_end + 1, "expectRule"), &expect_rule);
        parse_json_string(find_key_in_object(p, obj_end + 1, "expectAction"), expect_action, sizeof expect_action);

        const char *sample = find_key_in_object(p, obj_end + 1, "sample");
        const char *sample_end = sample ? match_brace(sample, '{', '}') : NULL;
        char sip[64] = "", sproto[16] = "TCP", sdomain[256] = "";
        int sport = 80, has_sdomain = 0;
        if (sample && sample_end) {
            parse_json_string(find_key_in_object(sample, sample_end + 1, "ip"), sip, sizeof sip);
            parse_json_string(find_key_in_object(sample, sample_end + 1, "proto"), sproto, sizeof sproto);
            parse_json_int(find_key_in_object(sample, sample_end + 1, "port"), &sport);
            has_sdomain = parse_first_string_in_array(find_key_in_object(sample, sample_end + 1, "domains"), sdomain, sizeof sdomain);
        }

        struct pb_rule rules[16];
        size_t nrules = 0;
        memset(rules, 0, sizeof rules);
        const char *rarr = find_key_in_object(p, obj_end + 1, "rules");
        const char *rarr_end = rarr ? match_brace(rarr, '[', ']') : NULL;
        if (rarr && rarr_end) {
            const char *rp = rarr + 1;
            while (rp < rarr_end && nrules < 16) {
                rp = skip_ws(rp);
                if (rp >= rarr_end || *rp == ']') break;
                if (*rp == ',') { rp++; continue; }
                if (*rp != '{') break;
                const char *rend = match_brace(rp, '{', '}');
                if (!rend) break;
                char hosts[256] = "*", ports[64] = "*", proto[16] = "BOTH", action[16] = "DIRECT", err[128];
                int enabled = 1;
                parse_json_string(find_key_in_object(rp, rend + 1, "hosts"), hosts, sizeof hosts);
                parse_json_string(find_key_in_object(rp, rend + 1, "ports"), ports, sizeof ports);
                parse_json_string(find_key_in_object(rp, rend + 1, "proto"), proto, sizeof proto);
                parse_json_string(find_key_in_object(rp, rend + 1, "action"), action, sizeof action);
                parse_json_bool(find_key_in_object(rp, rend + 1, "enabled"), &enabled);
                if (pb_rule_parse(&rules[nrules], "*", hosts, ports, err, sizeof err)) {
                    rules[nrules].protocol = proto_from_str(proto);
                    rules[nrules].action = action_from_str(action);
                    rules[nrules].enabled = enabled != 0;
                    nrules++;
                }
                rp = rend + 1;
            }
        }

        int fam = AF_INET;
        uint8_t addr[16];
        fill_addr(&fam, addr, sip);
        const char *doms[1] = { sdomain };
        int ip_proto = strcmp(sproto, "UDP") == 0 ? IPPROTO_UDP : IPPROTO_TCP;
        int hit = pb_rules_eval(rules, nrules, "/bin/app", fam, addr, (uint16_t)sport, ip_proto,
                                has_sdomain == 1 ? doms : NULL, has_sdomain == 1 ? 1 : 0);
        CHECK(id, hit + 1 == expect_rule && hit >= 0 && rules[hit].action == action_from_str(expect_action));
        for (size_t i = 0; i < nrules; i++) pb_rule_free(&rules[i]);

        count++;
        p = obj_end + 1;
    }
    CHECK("priorityCases_non_empty", count > 0);
}

int main(int argc, char **argv)
{
    const char *path = argc > 1 ? argv[1] : getenv("PB_SHARED_CASES");
    if (!path || !*path) path = "tests/shared_rule_cases.json";
    char *json = read_entire_file(path);
    if (!json) {
        fprintf(stderr, "FAIL: cannot read shared rule cases file '%s'\n", path);
        return 1;
    }
    run_match_cases(json);
    run_priority_cases(json);
    free(json);
    printf(fails ? "SHARED RULES TESTS FAILED (%d)\n" : "shared rules tests (Linux JSON): ALL PASS (%d checks)\n", fails ? fails : passed);
    return fails != 0;
}
