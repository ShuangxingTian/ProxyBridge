#!/bin/bash
# Compiles each logic test against the real extension sources and runs it. No installed extension or
# network needed, this is what could run on a hosted CI runner. Needs the Xcode command line tools.
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT="$HERE/../../ProxyBridge/extension"
APP="$HERE/../../ProxyBridge/ProxyBridge"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

run_test() {   # <test file> <extension sources...>
    local test="$1"; shift
    cp "$HERE/$test" "$TMP/main.swift"
    swiftc -o "$TMP/test" "$@" "$TMP/main.swift" -framework NetworkExtension 2>"$TMP/build.log" \
        || { echo "build failed for $test"; grep -E "error:" "$TMP/build.log" | head; exit 1; }
    "$TMP/test"
}

run_test matcher_tests.swift "$EXT/AppProxyProvider.swift" "$EXT/DNSMapStore.swift" "$EXT/FlowFailure.swift" "$EXT/ProviderDiagnostics.swift"
run_test dnsmap_tests.swift "$EXT/DNSMapStore.swift"
run_test udpendpoint_tests.swift "$EXT/UDPFlowEndpoint.swift" "$EXT/AppProxyProvider.swift" "$EXT/DNSMapStore.swift" "$EXT/FlowFailure.swift" "$EXT/ProviderDiagnostics.swift"
run_test appinput_tests.swift "$APP/ProxyURL.swift" "$APP/AppRulePattern.swift"
run_test chainparse_tests.swift "$EXT/AppProxyProvider.swift" "$EXT/DNSMapStore.swift" "$EXT/FlowFailure.swift" "$EXT/ProviderDiagnostics.swift"
run_test chain_tests.swift "$APP/ProxyChain.swift" "$APP/CLIProfile.swift" "$APP/DefaultProxy.swift"
run_test flowfailure_tests.swift "$EXT/FlowFailure.swift"
run_test diagnostics_tests.swift "$EXT/ProviderDiagnostics.swift"
run_test logfilter_tests.swift "$APP/LogFilter.swift"
run_test cli_tests.swift "$APP/CLIArguments.swift" "$APP/CLIProfile.swift" "$APP/CLIText.swift" "$APP/DefaultProxy.swift" "$APP/ProxyChain.swift"

cp "$HERE/shared_rules_tests.swift" "$TMP/main.swift"
swiftc -o "$TMP/test" "$EXT/AppProxyProvider.swift" "$EXT/DNSMapStore.swift" "$EXT/FlowFailure.swift" "$EXT/ProviderDiagnostics.swift" "$HERE/../../../tests/SharedSuite.swift" "$TMP/main.swift" -framework NetworkExtension 2>"$TMP/build.log" \
    || { echo "build failed for shared_rules_tests.swift"; grep -E "error:" "$TMP/build.log" | head; exit 1; }
"$TMP/test" "$HERE/../../../tests/shared_rule_cases.json"

cp "$HERE/routing_ipc_tests.swift" "$TMP/main.swift"
swiftc -o "$TMP/test" "$EXT/AppProxyProvider.swift" "$EXT/DNSMapStore.swift" "$EXT/FlowFailure.swift" "$EXT/ProviderDiagnostics.swift" "$APP/RuleManager.swift" "$APP/DefaultProxy.swift" "$TMP/main.swift" -framework NetworkExtension 2>"$TMP/build.log" \
    || { echo "build failed for routing_ipc_tests.swift"; grep -E "error:" "$TMP/build.log" | head; exit 1; }
"$TMP/test"
