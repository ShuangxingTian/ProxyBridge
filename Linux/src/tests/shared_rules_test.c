// Verifies Linux/src/pb_rules.c against the cross-platform rule cases in tests/shared_rule_cases.json.
#include <arpa/inet.h>
#include <stdio.h>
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

struct case_row {
    const char *id;
    const char *pattern;
    const char *ip;
    const char *domain;
    const char *ports;
    uint16_t port;
    int expect;
    int expect_reject_parse;
};

int main(void)
{
    static const struct case_row rows[] = {
        { "domain_exact", "example.com", "93.184.216.34", "example.com", "*", 443, 1, 0 },
        { "domain_case_insensitive", "GitHub.COM", "140.82.121.4", "github.com", "*", 443, 1, 0 },
        { "domain_exact_miss_subdomain", "github.com", "140.82.121.4", "api.github.com", "*", 443, 0, 0 },
        { "domain_wildcard_sub", "*.github.com", "140.82.121.4", "api.github.com", "*", 443, 1, 0 },
        { "domain_wildcard_lookalike", "*.github.com", "1.2.3.4", "evilgithub.com", "*", 443, 0, 0 },
        // Linux intentionally does not match bare apex for "*.github.com" (see rules_test.c:89)
        { "domain_wildcard_apex_linux", "*.github.com", "140.82.121.4", "github.com", "*", 443, 0, 0 },
        { "domain_wildcard_middle", "*google*", "142.250.1.1", "www.google.co.uk", "*", 443, 1, 0 },
        { "ipv4_exact_hit", "10.0.0.5", "10.0.0.5", NULL, "*", 80, 1, 0 },
        { "ipv4_exact_miss", "10.0.0.5", "10.0.0.6", NULL, "*", 80, 0, 0 },
        { "ipv4_wildcard_octet", "192.168.1.*", "192.168.1.42", NULL, "*", 80, 1, 0 },
        { "ipv4_cidr_8_hit", "10.0.0.0/8", "10.9.8.7", NULL, "*", 80, 1, 0 },
        { "ipv4_cidr_8_miss", "10.0.0.0/8", "11.0.0.1", NULL, "*", 80, 0, 0 },
        { "ipv4_cidr_25_hit", "192.168.1.128/25", "192.168.1.200", NULL, "*", 443, 1, 0 },
        { "ipv4_cidr_25_miss", "192.168.1.128/25", "192.168.1.127", NULL, "*", 443, 0, 0 },
        { "ipv4_cidr_invalid_prefix", "10.0.0.0/33", "10.0.0.1", NULL, "*", 80, 0, 1 },
        { "ipv6_exact_expanded", "::1", "0:0:0:0:0:0:0:1", NULL, "*", 443, 1, 0 },
        { "ipv6_cidr_hit", "2001:db8::/32", "2001:db8:abcd::1", NULL, "*", 443, 1, 0 },
        { "ipv6_cidr_miss", "2001:db8::/32", "2001:db9::1", NULL, "*", 443, 0, 0 },
        { "ipv4_does_not_match_ipv6", "10.0.0.0/8", "2001:db8::1", NULL, "*", 80, 0, 0 },
        { "port_list_hit", "*", "1.1.1.1", NULL, "80; 443", 443, 1, 0 },
        { "port_list_miss", "*", "1.1.1.1", NULL, "80; 443", 8080, 0, 0 },
        { "port_range_hit", "*", "1.1.1.1", NULL, "8000-8100", 8050, 1, 0 },
        { "port_range_miss", "*", "1.1.1.1", NULL, "8000-8100", 8101, 0, 0 },
        { "port_reversed_miss", "*", "1.1.1.1", NULL, "9000-8000", 8500, 0, 1 },
    };

    for (size_t i = 0; i < sizeof(rows) / sizeof(rows[0]); i++) {
        const struct case_row *tc = &rows[i];
        struct pb_rule r;
        char err[128];
        bool ok = pb_rule_parse(&r, "*", tc->pattern, tc->ports, err, sizeof err);
        if (tc->expect_reject_parse) {
            CHECK(tc->id, !ok);
            continue;
        }
        CHECK(tc->id, ok);
        if (!ok) continue;
        int fam = AF_INET;
        uint8_t addr[16];
        fill_addr(&fam, addr, tc->ip);
        const char *doms[1] = { tc->domain };
        bool matched = pb_rule_match_dest(&r, fam, addr, tc->port, tc->domain ? doms : NULL, tc->domain ? 1 : 0);
        CHECK(tc->id, matched == (tc->expect != 0));
        pb_rule_free(&r);
    }

    // Priority checks
    {
        struct pb_rule rules[2];
        char err[128];
        uint8_t addr[16];
        int fam;
        memset(rules, 0, sizeof rules);
        pb_rule_parse(&rules[0], "*", "10.0.0.0/8", "*", err, sizeof err);
        rules[0].enabled = true; rules[0].action = RULE_ACTION_DIRECT; rules[0].protocol = RULE_PROTOCOL_BOTH;
        pb_rule_parse(&rules[1], "*", "*", "*", err, sizeof err);
        rules[1].enabled = true; rules[1].action = RULE_ACTION_BLOCK; rules[1].protocol = RULE_PROTOCOL_BOTH;
        fill_addr(&fam, addr, "10.1.2.3");
        CHECK("first_match_wins", pb_rules_eval(rules, 2, "/bin/app", fam, addr, 443, IPPROTO_TCP, NULL, 0) == 0);
        rules[0].enabled = false;
        CHECK("disabled_rule_skipped", pb_rules_eval(rules, 2, "/bin/app", fam, addr, 443, IPPROTO_TCP, NULL, 0) == 1);
        pb_rule_free(&rules[0]);
        pb_rule_free(&rules[1]);
    }

    printf(fails ? "SHARED RULES TESTS FAILED (%d)\n" : "shared rules tests (Linux): ALL PASS (%d checks)\n", fails ? fails : passed);
    return fails != 0;
}
