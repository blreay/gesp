// judgekit 版最小测试程序：argv[1] = 学生可执行文件。
// 两组用例与 tester.cpp 完全一致：输入 "1 2" 期望 "3"；输入 "5 7" 期望 "12"。
#include <bits/stdc++.h>
#include "judgekit.h"
using namespace std;
int main(int argc, char** argv) {
  if (argc < 2) { cout << "用法: " << argv[0] << " <学生程序>" << endl; return 2; }
  vector<pair<string, string>> tests = { {"1 2", "3"}, {"5 7", "12"} };
  int failed = 0;
  cout << "==== 测试开始 ====" << endl;
  for (size_t i = 0; i < tests.size(); i++) {
    string actual = jk::trim(jk::runStudent(argv[1], tests[i].first));
    bool ok = actual == tests[i].second;
    jk::verdict(tests[i].second, ok);
    if (ok) cout << "用例 " << (i + 1) << " 通过" << endl;
    else { failed++; cout << "用例 " << (i + 1) << " 失败 | 输入: [" << tests[i].first
           << "] | 期望: [" << tests[i].second << "] | 实际: [" << actual << "]" << endl; }
  }
  jk::finish();
  if (failed == 0) { cout << "全部通过 (" << tests.size() << "/" << tests.size() << ")" << endl; return 0; }
  cout << "未全部通过 (" << (tests.size() - failed) << "/" << tests.size() << ")" << endl;
  return 1;
}
