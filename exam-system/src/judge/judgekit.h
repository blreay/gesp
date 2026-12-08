// judgekit.h — exam-system 标准判题套件（header-only，C++14 兼容）。
// 由判题器（src/services/judge.js）与验收脚本（scripts/verify_bank.js）在编译前
// 写入测试程序同一目录；试卷 JSON 中的 test_program 只需 #include "judgekit.h"。
//
// 用法一（kit 托管运行考生程序）：
//   string out = jk::trim(jk::runStudent(argv[1], input)); // 写 case_NN_in/out.txt
//   bool ok = (out == expected);
//   jk::verdict(expected, ok);                              // 写 case_NN_exp.txt + 记录
// 用法二（测试程序自行运行考生程序）：
//   jk::record(input, actual, expected, passed);            // 自动编号，一次写齐三文件
// 收尾（main 末尾，原 return 语句之前）：
//   jk::finish();  // 写 result.json + 打印 "[judgekit] N/M passed"
//
// 环境变量 JUDGE_CASE_DIR：判题器注入的工件目录（绝对路径）；未设置时回退 ./cases，
// 保证测试程序可脱离判题器独立运行（verify_bank / 手工调试）。
#ifndef JUDGEKIT_H
#define JUDGEKIT_H

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <sys/types.h>

namespace jk {

struct Rec { int idx; bool pass; };

inline const std::string& caseDir() {
    static std::string dir = [] {
        const char* e = getenv("JUDGE_CASE_DIR");
        std::string d = (e && *e) ? std::string(e) : std::string("cases");
        mkdir(d.c_str(), 0755);
        return d;
    }();
    return dir;
}

inline std::string pad2(int n) {
    char b[8];
    snprintf(b, sizeof(b), "%02d", n);
    return std::string(b);
}

inline int& cursor() { static int n = 0; return n; }
inline std::vector<Rec>& recs() { static std::vector<Rec> v; return v; }

inline void writeAll(const std::string& p, const std::string& content) {
    std::ofstream f(p.c_str());
    f << content;
}

inline std::string readAll(const std::string& p) {
    std::ifstream f(p.c_str());
    return std::string((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
}

inline std::string trim(const std::string& s) {
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

inline std::string caseBase(int idx) { return caseDir() + "/case_" + pad2(idx); }

// 用法一：运行考生程序（stdin 重定向，stdout+stderr 合并），落盘 in/out 两文件，返回原始输出。
inline std::string runStudent(const std::string& progPath, const std::string& input) {
    int idx = ++cursor();
    writeAll(caseBase(idx) + "_in.txt", input);
    std::string cmd = "\"" + progPath + "\" < " + caseBase(idx) + "_in.txt > "
                    + caseBase(idx) + "_out.txt 2>&1";
    int ret = system(cmd.c_str());
    (void)ret;
    return readAll(caseBase(idx) + "_out.txt");
}

// 用法一配套：为 runStudent 刚运行的当前 case 写 exp 文件并记录判定。
inline void verdict(const std::string& expected, bool passed) {
    int idx = cursor();
    if (idx < 1) return;
    writeAll(caseBase(idx) + "_exp.txt", expected);
    recs().push_back(Rec{idx, passed});
}

// 用法二：自带运行逻辑的测试程序一次性提交四元组（自动编号）。
inline void record(const std::string& input, const std::string& actual,
                   const std::string& expected, bool passed) {
    int idx = ++cursor();
    writeAll(caseBase(idx) + "_in.txt", input);
    writeAll(caseBase(idx) + "_out.txt", actual);
    writeAll(caseBase(idx) + "_exp.txt", expected);
    recs().push_back(Rec{idx, passed});
}

// 收尾：写 result.json（caseDir 内）、打印汇总。不决定进程退出码（由调用方保持原语义）。
inline void finish() {
    int passed = 0;
    for (size_t i = 0; i < recs().size(); i++) if (recs()[i].pass) passed++;
    std::string json = "{\"cases\":[";
    for (size_t i = 0; i < recs().size(); i++) {
        if (i) json += ",";
        json += "{\"i\":";
        json += std::to_string(recs()[i].idx);
        json += ",\"pass\":";
        json += recs()[i].pass ? "true" : "false";
        json += "}";
    }
    json += "],\"passed\":";
    json += std::to_string(passed);
    json += ",\"total\":";
    json += std::to_string(recs().size());
    json += "}";
    writeAll(caseDir() + "/result.json", json);
    std::cout << "[judgekit] " << passed << "/" << recs().size() << " passed" << std::endl;
}

} // namespace jk

#endif // JUDGEKIT_H
