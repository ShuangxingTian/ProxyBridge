// Isolated process. Never starts capture, contacts a daemon, or reads user profiles.
#include <assert.h>
#include <string.h>
#include "../ProxyBridge.h"
#include "../pb_internal.h"
#include "../../profile/pb_profile.h"

static void verify_chain(void)
{
    struct pb_proxy hops[PB_MAX_HOPS];
    assert(pb_core_get_route(0, hops) == 2);
    assert(!strcmp(hops[0].host, "127.0.0.2"));
    assert(!strcmp(hops[1].host, "127.0.0.1"));
}

int main(void)
{
    const char *json = "{\"DefaultProxyId\":3,\"ProxyConfigs\":["
        "{\"Id\":1,\"Type\":\"HTTP\",\"Host\":\"127.0.0.1\",\"Port\":8080},"
        "{\"Id\":2,\"Type\":\"SOCKS5\",\"Host\":\"127.0.0.2\",\"Port\":1080},"
        "{\"Id\":3,\"Type\":\"CHAIN\",\"Chain\":[2,1]}],"
        "\"ProxyRules\":[{\"Action\":\"BLOCK\",\"TargetHosts\":\"10.0.0.0/8\",\"TargetPorts\":\"443\"}]}";
    struct pbp_profile p;
    char err[256];
    assert(pbp_parse(json, strlen(json), &p, err, sizeof err) == 0);
    assert(ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    verify_chain();
    char *old = p.rules[0].ports;
    p.rules[0].ports = "9000-8000";
    assert(!ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    verify_chain();
    p.rules[0].ports = old;
    // Invalid chain hop, invalid default proxy, and dangling rule proxy_id must all fail without mutating active state.
    p.proxies[2].hops[1] = 99;
    assert(!ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    verify_chain();
    p.proxies[2].hops[1] = 1;
    p.default_proxy_id = 77;
    assert(!ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    verify_chain();
    p.default_proxy_id = 3;
    p.rules[0].action = RULE_ACTION_PROXY;
    p.rules[0].proxy_id = 88;
    assert(!ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    verify_chain();
    p.rules[0].action = RULE_ACTION_BLOCK;
    p.rules[0].proxy_id = 0;
    ProxyBridge_BeginBatch();
    assert(!ProxyBridge_ReplaceProfile(&p, err, sizeof err));
    ProxyBridge_EndBatch();
    verify_chain();
    pbp_free(&p);
    struct pbp_profile empty = {0};
    assert(ProxyBridge_ReplaceProfile(&empty, err, sizeof err));
    struct pb_proxy hops[PB_MAX_HOPS];
    assert(pb_core_get_route(0, hops) < 0);
    return 0;
}
