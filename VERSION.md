# V0.7.0-beta.1 交易决策与 ST-001

交易决策按工作流程拆分为独立菜单。新增 U 本位合约多周期 ST-001、审核后模拟成交、可重复回测及复盘 CSV。现货增加趋势跟随、突破回踩、K 线吞没及 MACD。实时新增仓位需人工审批，旧自动模拟持仓保留退出。见[操作与升级说明](docs/decision/README.md)。

# V0.6.0-beta.1 现货模拟

新增 1h EMA 交叉、双模拟账户、限时审批、独立 SQLite 账本、历史与 CSV 回放、行情诊断及六标签工作台。旧人工记录保留在原库。参见[演示、参数、限制及回退说明](docs/decision/README.md)。

# V0.5.0 开发候选版

新增人工交易决策闭环：小时K线、EMA趋势规则、人工扫描、审核、成交及平仓登记、净盈亏汇总。仅支持USDT线性合约单次完整平仓登记。AI、宏观、自动扫描、完整风控、回测、邮件及完整前端构建仍未完成。基于V0.3.4候选版，遗留模块未彻底清除。

# TradeDesk 版本记录

## V0.3.4（修复候选版）

- 基线：用户上传的 V0.3.3 完整项目。
- 关注列表按市场独立初始化，取消前端重复验证；网络异常允许保存待验证关注，币安 -1121 拒绝添加。
- 隐藏非币安交易入口、停用相关监控及资金费率订阅，拒绝专属 API；清理专属表及明确标记的共享记录。
- 兼容性限制：遗留模块、依赖、空表结构仍存在，未完成彻底源码剥离。
- 测试：公共行情及关注列表 7 项通过；未验证完整构建、Windows、真实网络。
- 升级前停止程序并备份数据库。首次打开数据库会清理非币安记录。


---

# V0.3.3
基于 V0.3.2 增量升级。系统管理 → 接口诊断 → 行情刷新设置，默认 3 秒，允许 1–60 整数秒。保存到现有 system-settings.json，后端缓存立即采用新间隔，重新进入行情页面加载新定时器。仅影响公共行情价格，不改变交易接口、关注数据库、WS 诊断或其他超时策略。覆盖前备份，停止服务，覆盖后 npm run build / npm run dev。无新增依赖。


---

# 0.3.2
Requires 0.3.1. Back up project and SQLite before overlay. Existing U-margined watchlist remains authoritative; spot and coin-margined use a separate market-keyed table in the same SQLite database to preserve legacy schema compatibility. Browser lists are merged once per market, without reviving database removals; browser-only removals are not migrated. No new dependencies. Run npm run build then npm run dev.


---

# V0.3.1
基于 V0.3.0 + UI patch。市场行情改为三个独立标签及 REST 自动轮询，关注列表保存在浏览器；旧 U 本位数据库关注列表不删除，但不自动迁移。账户检测分项执行只读 REST 请求，不返回密钥、签名或余额，不改变交易权限。无需新增依赖。停止服务后覆盖根目录，npm run build 后 npm run dev。未完成 Windows 和前端构建验证。


---

# TradeDesk 0.3.0
- 六组菜单默认折叠，单组展开，隐藏滚动条但保留滚动能力；用户标识移至顶部。
- 新增独立公共行情面板：现货、U本位、币本位，REST价格、交易对、小时K线；原合约关注行情保留。
- 接口诊断新增官方公共 REST/WS 地址选择、每市场网络模式、实际 WS 成交消息检测。配置重启生效，仅作用于新增公共行情及诊断。
- REST 内存缓存（最多256项），失败时明确标记旧数据。未实现持久化历史缓存、自动故障切换、公共行情持续WS订阅、统一交易风控；原交易执行与策略不变。
- 不解决地区资格限制；直连模式仅禁用应用层代理。
- 测试：新增公共行情及配置测试通过；未完成前端构建或Windows运行验证。
## 升级
安全停止实盘任务并退出服务，备份整个项目。增量包覆盖同名文件，保留 node_modules、.env、.env.local、.trade-data。依赖版本未变。执行 npm run build 检查，再 npm run dev。失败可恢复备份。


---

# TradeDesk V0.2.0 系统管理增强版

## Windows 升级
1. 停止原服务前确认没有进行中的实盘任务及未处理订单。备份原目录（包括 .trade-data、.env、.env.local）。
2. 解压到新目录；复制原 .env、.env.local 和已安全停止后的 .trade-data 到新目录。不要共享这些文件。旧版保留以便回滚；不要同时运行两个实盘实例。
3. 使用 Node.js 22.21+ 的 22.x 或 24.5+，运行 npm ci，然后 npm run dev。访问 http://127.0.0.1:9632。
4. 在系统管理中配置账户和邮箱，保存后安全重启。先使用只读 API。接口诊断可直接运行，无需账户密钥。

## 配置实现
页面保存到 .trade-data/system-settings.json，启动时覆盖同名环境变量；未设置字段沿用原环境变量。清除配置写入空值以禁用原配置。密钥不回显，空输入保留已有密钥。配置文件为本机明文，依赖 Windows 文件权限及磁盘保护，不是加密保险库；请限制目录访问权限。不要提交或发送该文件。接口限制为本机同源请求。保存不会热切换账户或自动重启。
账户检查复用当前运行账户会话，不保证交易权限；邮箱测试复用现有发送服务。资讯配置复用原通知设置。接口诊断使用现有后端 REST 传输，仅公共接口，报告不包含密钥或代理地址。HTTP 200 不保证完整业务数据有效。当前未实现主动 WebSocket 探测、自动备用数据源、地区限制解除或统一交易风控。

## 测试
node --test server/system-settings.test.js：新增配置与诊断模拟测试。完整依赖安装、Vue 构建及 Windows 实际运行需要在目标环境验证。当前容器 Node 22.16，npm 离线缓存缺少依赖。

## 验收
- 六组导航及十四个页面入口；原十个业务页面仍可进入。
- 保存账户/邮箱后刷新页面，密钥不回显；重启后验证账户或发送测试邮件。
- 诊断显示各接口状态，导出 JSON；451 独立标记。
- 市场行情交易对基础列表失败提示与已有行情更新区分。

