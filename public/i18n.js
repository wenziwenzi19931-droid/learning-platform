(function () {
  'use strict';
  const messages = {
    zh: { welcome: '欢迎来到学习平台', subtitle: '开启您的学习之旅', accountLogin: '工号登录', accountPlaceholder: '请输入工号', password: '密码', remember: '记住我', forgot: '忘记密码?', signIn: '立即登录', otherLogin: '其他登录方式', brand: '学习平台', logout: '退出' },
    en: { welcome: 'Welcome to Learning Platform', subtitle: 'Start your learning journey', accountLogin: 'Account sign in', accountPlaceholder: 'Enter your account', password: 'Password', remember: 'Remember me', forgot: 'Forgot password?', signIn: 'Sign in', otherLogin: 'Other sign-in options', brand: 'Learning Platform', logout: 'Sign out' }
  };
  const phrases = {
    '请求失败':'Request failed', '账号、工号或手机号已存在':'Account, employee ID, or phone number already exists',
    '不能删除当前登录账号':'Cannot delete the currently signed-in account', '一级管理员账号不能删除':'Cannot delete a primary administrator',
    '二级管理员只能删除自己管理的学员':'Administrators can only delete learners assigned to them', '只能管理自己的学员':'You can only manage learners assigned to you',
    '只能删除自己的学员':'You can only delete learners assigned to you', '只能管理自己学员的作业':'You can only manage assignments from learners assigned to you',
    '只能批阅自己学员的作业':'You can only review assignments from learners assigned to you',
    '仅一级管理员可操作':'Only primary administrators can perform this action', '仅一级管理员可查看问题反馈':'Only primary administrators can view feedback',
    '仅一级管理员可复制该项':'Only primary administrators can copy this item', '仅一级管理员可强制删除并清除学习记录':'Only primary administrators can permanently delete this item and its learning records',
    '仅一级管理员可删除该项':'Only primary administrators can delete this item', '仅一级管理员可设置该项':'Only primary administrators can change this setting',
    '仅一级管理员可重置':'Only primary administrators can reset', '需要管理员权限':'Administrator access is required',
    '错题不存在':'Question not found', '试卷不存在':'Assessment not found', '原内容不存在':'Original content not found',
    '该考试未分配给你':'This assessment has not been assigned to you', '考试提交失败，请稍后重试':'Could not submit the assessment. Try again later',
    '考试正在批阅，请稍候':'The assessment is being graded. Please wait', '练习卷不能用于正式考试，请创建正式考试卷':'Practice assessments cannot be used as formal exams. Create a formal exam',
    '正式考试卷不能单独批阅':'Formal exam questions cannot be graded separately', '正式考试卷不能作为练习提交':'Formal exams cannot be submitted as practice',
    '试卷创建后不能更改练习卷或考试卷类型，请新建试卷':'An assessment cannot be changed between practice and formal exam after creation. Create a new assessment',
    '该内容不支持复制新版':'This content cannot be copied as a new version', '只能复制自己创建的学习项目':'You can only copy learning projects you created',
    '该内容已有历史学习/考试/分配记录，不能删除；请改为下架或停用。':'This item has learning, assessment, or assignment history and cannot be deleted. Unpublish or disable it instead.',
    '该内容已有学习/考试/分配记录，不能直接改核心结构；请复制为新版本后再发布。':'This item has learning, assessment, or assignment history. Copy it as a new version to change its core structure.',
    '该上传入口已停用，请使用新版安全上传接口':'This upload endpoint is disabled. Use the current upload endpoint', '该文件不是可预览表格':'This file is not a previewable spreadsheet',
    '没有可沉淀的数据':'No data available to save', '没有可转换的数据':'No data available to convert', '没有找到该链接清洗内容':'No processed content was found for this link',
    '请求数据包含不安全字段':'The request contains unsafe fields', '请输入你的花名':'Enter your display name', '请输入商品链接或商品 ID':'Enter a product URL or ID',
    '请输入问题':'Enter a question', '请先登录后再创建学习角色':'Sign in before creating a learner profile', '请先登录后再设置学员头像':'Sign in before setting an avatar',
    '请先通过正式考试':'Pass the formal exam first', '请先选择要沉淀的数据':'Select data to save first', '请先选择要转换的数据':'Select data to convert first',
    '请先选择用于出题的资料':'Select materials for question generation first', '请先粘贴链接':'Paste a link first', '请选择岗位':'Select a position',
    '请选择学员归属的二级管理员':'Select the learner’s assigned administrator', '请选择中心':'Select a division',
    '缺少分析数据':'Analysis data is missing', '缺少图片描述':'Image description is missing', '缺少训战对话记录':'Training conversation is missing',
    '缺少资料 ID':'Material ID is missing', '缺少作业标识':'Assignment ID is missing', '缺少钉钉免登授权码':'DingTalk authorization code is missing',
    '钉钉配置未完成':'DingTalk configuration is incomplete', '未登录或登录已过期':'Your session has expired. Please sign in again.',
    '未收到表格文件':'Spreadsheet file was not received', '未收到截图':'Screenshot was not received', '未收到名单表格文件':'Roster spreadsheet was not received', '未收到文件':'File was not received',
    '未找到可绑定的学习平台账号，请联系管理员先维护手机号或工号':'No matching account was found. Ask an administrator to update your phone number or employee ID',
    '未知集合':'Unknown collection', '无权查看该资料':'You do not have access to this material', '原文件不存在':'Original file not found',
    '原文件不存在，无法生成预览':'Original file not found; the preview cannot be generated', '资料文件不存在':'Material file not found',
    '只有 Word / PPT 文件需要生成 PDF 预览':'PDF preview generation is available for Word and PowerPoint files',
    '资料正文太少，请先上传可提取文字的 PDF/Word/Excel，或手动补充资料正文':'Add more material text or upload a PDF, Word, or Excel file with extractable text',
    '完成任意一项学习项目后才能生成证书':'Complete a learning project before generating a certificate',
    '为防误删，生产环境已禁用一键重置。如确需，请在 .env 设 ALLOW_RESET=1 并重启服务。':'Reset is disabled. If required, set ALLOW_RESET=1 in .env and restart the server.',
    '请先填写学习地图名称':'Enter a learning map name first', '请至少配置 1 个阶段后再发布':'Add at least one stage before publishing',
    '请至少配置 1 个可计入进度的学习内容':'Add at least one item that counts toward progress', '请先填写资料标题':'Enter a material title first',
    '请先选择资料板块':'Select a material category first', '发布资料前请上传文件或填写文字内容':'Upload a file or enter text before publishing',
    '请先填写学习项目名称':'Enter a learning project name first', '发布学习项目前请至少选择 1 名学员或设置 Moka 组织范围':'Select at least one learner or configure a Moka organization scope before publishing',
    '发布学习项目前请至少配置 1 个阶段':'Add at least one stage before publishing the learning project',
    '发布学习项目前请至少配置课程、考试、作业或阶段内容':'Add a material, assessment, assignment, or stage content before publishing',
    '请先填写项目名称':'Enter a project name first', '发布项目前请至少配置 1 个阶段':'Add at least one stage before publishing the project',
    '单选题':'Single choice', '多选题':'Multiple choice', '判断题':'True / false',
    '，统计你爬到第几层。':'. See how high you can climb.', '还没有人登塔':'No one has climbed yet', '快来抢冠军！':'Be the first to reach the top!',
    '文化基石':'Cultural foundations', '团队协作':'Teamwork', '用户思维':'User focus', '价值共创':'Creating value together', '传承巅峰':'Passing on excellence',
    '制度入门':'Policy basics', '流程规范':'Process standards', '合规意识':'Compliance awareness', '管理进阶':'Advanced management', '制度楷模':'Policy role model',
    '产品认知':'Product basics', '卖点理解':'Understanding benefits', '场景应用':'Applying to scenarios', '方案专家':'Solution expert', '产品大神':'Product master',
    '学习地图尚未保存，退出将丢失未保存的修改。仍要退出吗？':'A learning map has unsaved changes that will be lost. Sign out anyway?',
    '继续努力，超越自己，成为下一位榜首！':'Keep learning and aim for the top!',
    '⏱️ 满 2 小时 · 🕔 满 5 小时 · 🏅 满 10 小时':'⏱️ 2 hours · 🕔 5 hours · 🏅 10 hours',
    '持续学习自动点亮时长勋章':'Keep learning to unlock time-based badges',
    '你已有可生成的结业证书。':'Your completion certificate is ready to generate.',
    '完成任意一项学习项目后即可点亮正式结业证书。':'Complete a learning project to unlock your completion certificate.',
    '正在保存…':'Saving…', '保存失败，修改尚未保存':'Save failed; changes are not saved', '有未保存的修改':'Unsaved changes', '重试保存':'Retry save',
    '项目分析':'Project analysis', '地图分析':'Learning map analysis', '没有匹配的能力项':'No matching competencies',
    '已下架':'Unpublished', '已发布，已同步到学员端':'Published and available to learners', '已下架，学员端不再显示':'Unpublished and no longer visible to learners',
    "布置学习项目":"Assign learning projects",
    "按阶段编排资料库和试题库，选择学员或导入名单，发布后同步到学员端。":"Organize materials and assessments into stages, assign learners or import a list, then publish to learners.",
    "+ 新建学习项目":"+ Create learning project",
    "当前筛选下没有学习项目":"No learning projects match these filters",
    "搜索项目 / 学员":"Search projects or learners",
    "已发布":"Published",
    "草稿":"Draft",
    "像管理课程一样管理能力模型：新增一个个能力项卡片（含要素详述与 Level 1-5）。给谁用请到「匹配能力模型」板块按部门 / 岗位分配。":"Create competency cards with descriptions and levels 1–5. Assign them by department or position under Assign competencies.",
    "还没有能力项，点右上角「+ 新增能力模型」开始创建":"No competencies yet. Select Add competency to get started.",
    "搜索能力名称 / 板块 / 详述":"Search competency names, categories, or descriptions",
    "为不同部门 / 岗位匹配能力模型：选择 Moka 组织范围，再勾选适用的能力项。学员会在「能力模型」里看到匹配给自己的能力。":"Select a Moka organization scope and the competencies for each department or position. Learners can see their assigned competencies.",
    "维护「中心 → 部门 → 岗位」三级架构。新增/改名后会自动同步到 学员管理、学习地图、能力模型、数据看板、资料板块 等所有用到的地方。":"Manage the division, department, and position hierarchy. Changes are reflected in learner management, maps, competencies, dashboards, and materials.",
    "➕ 新增中心":"➕ Add division",
    "➕ 部门":"➕ Department",
    "➕ 岗位":"➕ Position",
    "还没有岗位":"No positions yet",
    "如：中心":"For example: Division",
    "如：部门 / 渠道":"For example: Department or channel",
    "如：岗位 / 组别":"For example: Position or team",
    "配置经验积分体系：勋章库（图标 / 达成条件 / 绑定积分）与等级阈值。每份学习资料、每份试卷的「完成可获积分」在各自的编辑里设置，会自动汇总到学员的经验值与排行榜。":"Configure badges, their criteria and experience points, and level thresholds. Experience for materials and assessments is set in each item and contributes to learner progress and leaderboards.",
    "如：进阶达人":"For example: Advanced learner",
    "🌟 成长首页轮播图（学习平台标杆）":"🌟 Learner home carousel (featured stories)",
    "显示在学员「成长首页」最上方的轮播图。每个标杆可设：封面图、标题、文字故事、多张故事配图（学员点击轮播图后可左右滑动查看），也可关联外部链接。":"Featured stories appear at the top of the learner home page. Each can have a cover, title, story, multiple images, and an external link.",
    "平均完成度":"Average progress",
    "人均学到哪了":"Average learner progress",
    "完成率":"Completion rate",
    "完成全部内容":"Completed all content",
    "考试通过率":"Assessment pass rate",
    "作业提交率":"Assignment submission rate",
    "需关注":"Needs attention",
    "进度低于 60%":"Progress below 60%",
    "突出":"High performers",
    "高完成 + 高分":"High progress and scores",
    "待批作业":"Assignments awaiting review",
    "需要管理员处理":"Administrator action needed",
    "作业均分":"Average assignment score",
    "已批阅作业均分":"Average of reviewed assignments",
    "已提交作业":"Submitted assignments",
    "保留提交版本":"Submission versions retained",
    "考试均分":"Average assessment score",
    "作业":"Assignments",
    "能力点亮":"Competencies achieved",
    "状态":"Status",
    "完成度":"Progress",
    "学员明细":"Learner details",
    "学员对比":"Learner comparison",
    "当前范围没有试卷":"No assessments in this scope",
    '返回试卷列表':'Back to assessments', '下载当前成绩':'Download results', '查看统计':'View statistics',
    '全部中心':'All divisions', '全部地图':'All learning maps', '全部项目':'All projects', '全部学员':'All learners',
    '学习地图':'Learning maps', '待批阅':'Pending review', '已批阅':'Reviewed', '已通过':'Passed', '未通过':'Not passed', '未参加':'Not attempted',
    '搜索学员 / 工号 / 作业 / 文件':'Search learners, IDs, assignments, or files', '搜索试卷 / 学员 / 工号':'Search assessments, learners, or IDs',
    '试卷列表按是否存在对应成绩筛选；同一试卷可能同时包含通过和未通过的学员。':'Assessment filters match any learner with that result; an assessment can have both passed and not-passed learners.',
    '学习资料':'Learning materials', '管理课件、文件、工具，按板块与分级归类；勾选可设为首页精品课程。':'Manage learning materials, files, and tools. Organize them by category and feature selected items on the home page.',
    '+ 新增资料':'+ Add material', '搜索资料名称 / 说明 / 板块':'Search materials, descriptions, or categories',
    '考试题库':'Question bank', '从「新建试卷」进入后，可手动录入或上传 Excel 自动转换成线上试卷。':'Create an assessment manually or import questions from an Excel spreadsheet.',
    '+ 新建试卷':'+ New assessment', '搜索试卷名称 / 板块 / 题目':'Search assessments, categories, or questions',
    '徽章成就':'Achievements', '学习排行榜':'Leaderboard', '按经验值自动排行':'Ranked by experience points', '我的学习项目':'My learning projects',
    '只展示导师推送给你的任务':'Showing projects assigned to you', '还没有导师推送的学习项目':'No learning projects have been assigned yet',
    '标题':'Title', '类型':'Type', '板块':'Category', '简介':'Description', '展示与发布':'Display and publishing',
    '文字内容（AI 可读取）':'Text content (available to AI)', '上传文件（文档 / PDF / 图片 / 视频 / 音频）':'Upload file (documents, PDF, images, video, or audio)',
    '完成本资料可获经验积分（留空＝默认 30）':'Experience for completing this material (default: 30)',
    '分级（星越多＝越重要 / 质量越高）':'Rating (more stars indicate higher importance or quality)',
    '考试次数上限（练习卷不限制；考试卷留空默认 1 次）':'Attempt limit (practice is unlimited; formal exams default to one attempt)',
    '试卷标题':'Assessment title', '通过分数（默认 90，满分 100）':'Passing score (default 90 out of 100)',
    '考试次数上限（0 或留空 = 不限）':'Attempt limit (0 or blank means unlimited)',
    '完成考试可获经验积分（留空＝默认 50，按得分比例折算）':'Experience for the assessment (default 50; scaled by score)',
    '姓名':'Name', '工号':'Employee ID', '密码':'Password', '中心':'Division', '部门':'Department', '岗位':'Position', '职级':'Job level',
    '当前密码':'Current password', '新密码':'New password', '确认新密码':'Confirm new password',
    '保存':'Save', '取消':'Cancel', '关闭':'Close', '删除':'Delete', '编辑':'Edit', '搜索':'Search',
    '全部':'All', '新增资料':'Add material', '编辑资料':'Edit material', '新建试卷':'New assessment', '编辑试卷':'Edit assessment',
    '没有匹配的学习资料':'No matching learning materials', '还没有资料，点右上角「新增资料」':'No materials yet. Select Add material to get started.',
    '没有匹配的试卷':'No matching assessments', '还没有试卷':'No assessments yet',
    '上传文件后自动带入，可修改':'Automatically filled from the uploaded filename; editable', '一句话简介（选填）':'Short description (optional)',
    '上传文档后会自动填入正文，也可手动补充':'Extracted from the uploaded document; you can also edit it manually',
    '试卷封面图（16:9，可选；不传则用浅色底 + 标题前两字）':'Assessment cover (16:9, optional)',
    '达到该分数即判定为通过，如：90':'Minimum passing score, e.g. 90', '正式考试每人最多可考几次，如：2':'Maximum formal exam attempts, e.g. 2',
    '默认部门':'Default department', '默认分类':'Default category', '默认产品/场景':'Default product / scenario', '部门题库':'Department question bank',
    '客户问题（AI 会以此扮演客户提问）':'Customer question (used by AI for role-play)',
    '参考答案 / 标准话术':'Reference answer / standard response', '训练归属部门':'Training department',
    '训练包名称':'Training package name', '区分售前/售后':'Pre-sales / after-sales', '归属品类 / 场景':'Product category / scenario',
    '参考话术 / 标杆答案':'Suggested response / example answer', '回复要点（每行一个，AI 据此打分）':'Response criteria (one per line, used by AI)',
    '标杆聊天截图（可多张，学员端翻页查看）':'Example chat screenshots (multiple images supported)',
    '客户ID（可选，便于回到千牛找该客户）':'Customer ID (optional)', '千牛会话链接（可选，填了则学员端可一键跳转）':'Qianniu conversation link (optional)',
    '项目名称':'Project name', '能力项名称':'Competency name', '所属板块':'Category', '要素详述':'Competency details',
    '名称':'Name', '勋章名称':'Badge name', 'Emoji 图标（未上传图标时显示）':'Emoji icon (used when no image is uploaded)',
    '上传勋章图标（可选，优先于 Emoji 显示）':'Upload badge icon (optional; replaces emoji)', '勋章说明':'Badge description', '达成可获经验积分':'Experience awarded',
    '归属二级管理员':'Assigned administrator', '所属题库':'Question bank', '题型':'Question type', '解析（可选，答错时展示）':'Explanation (optional; shown for incorrect answers)',
    '答题时间（秒，超时算答错）':'Time per question in seconds (timeout counts as incorrect)', '导入到题库':'Import to question bank', '每题答题时间（秒）':'Time per question (seconds)',
    '账号（可选）':'Account (optional)', '手机号':'Mobile number', '昵称':'Nickname', '花名':'Display name',
    '直属上级':'Supervisor', '管理员级别':'Administrator level', '员工编号':'Employee ID',
    '学员姓名':'Learner name', '管理员姓名':'Administrator name', '选择学员':'Select learners',
    '学习项目名称':'Learning project name', '项目说明':'Project description', '项目封面图（展示在学员「学习项目」卡片上）':'Project cover (shown on learners’ project cards)',
    '发布':'Publish', '创建人':'Created by', '开始日期':'Start date', '结束日期':'End date', '截止日期':'Due date',
    '任务名称':'Task name', '学习目标':'Learning objectives', '通过标准':'Passing criteria', '阶段名称':'Stage name', '阶段说明':'Stage description',
    '题目类型':'Question type', '题干':'Question', '参考答案 / 标准回复':'Reference answer / standard reply',
    '判定关键点（每行一个，AI 据此打分）':'Scoring criteria (one per line, used by AI)', '你的回复':'Your answer',
    '解答正文（将作为 AI 的新知识）':'Answer text (used as new AI knowledge)',
    '产品':'Product', '分类':'Category', '平台':'Platform', '商品名称（可选）':'Product name (optional)',
    '商品链接或商品 ID':'Product URL or ID', '默认平台':'Default platform', '默认商品名称（可选）':'Default product name (optional)',
    '资料标题':'Material title', '资料板块':'Material category', '资料分类':'Material subcategory', '分级':'Rating',
    '新增学员':'Add learner', '编辑学员':'Edit learner', '新增管理员':'Add administrator', '编辑管理员':'Edit administrator',
    '修改密码':'Change password', '首次登录请修改密码':'Change your password on first login',
    '一级管理员':'Primary administrator', '二级管理员':'Administrator', '三级管理员':'Level 3 administrator', '四级管理员':'Level 4 administrator', '学员':'Learner',
    '↩ 返回管理端':'↩ Back to administration', '切换学员页面':'Switch to learner view',
    '问我任何问题':'Ask a question', '问我任何问题…':'Ask a question…', '收起':'Close',
    '登录已过期，请重新登录':'Your session has expired. Please sign in again.', '工号或密码错误':'Incorrect account or password', '未登录或账号已失效':'Your session has expired. Please sign in again.',
    '创建用户时必须设置密码':'A password is required for a new user', '密码至少 12 位':'Password must be at least 12 characters',
    '新密码至少 12 位':'New password must be at least 12 characters', '原密码不正确':'Current password is incorrect',
    '已保存':'Saved', '已删除':'Deleted', '上传失败':'Upload failed', '登录失败':'Sign-in failed', '登录中…':'Signing in…',
    '正式考试 · ':'Formal exam · ', '返回学习包':'Back to learning package', '返回':'Back',
    '提交正式考试':'Submit exam', '提交批阅':'Submit answers', '考试提交中…':'Submitting exam…', '批阅中…':'Grading…',
    '请输入你的答案…':'Enter your answer…', '考试时间到，系统自动交卷':'Time is up. Submitting your exam.',
    '考试提交失败，请重试':'Could not submit the exam. Please try again.',
    '回答正确。':'Correct.', '回答有误。':'Incorrect.', '全部选对。':'All selections are correct.', '部分选对。':'Partially correct.', '问答题已批阅。':'Written answer graded.',
    '服务端批阅（问答题可能使用模拟评分）':'Graded on the server (written answers may use simulated grading)',
    '优秀！你已熟练掌握本卷知识点，继续保持 👏':'Excellent! You have a strong grasp of this assessment. Keep it up 👏',
    '合格。整体不错，针对扣分题再巩固一下即可。':'Passed. Review the questions where you lost points.',
    '需加强。建议重新学习本学习包课件后再做一遍。':'More practice is needed. Review the materials and try again.',
    '✓ 通过':'✓ Passed', '✗ 未通过':'✗ Not passed',
    '至少 12 位':'At least 12 characters', '请输入当前密码':'Enter your current password', '再次输入新密码':'Re-enter your new password',
    '仅用于正式考试（创建后不可更改；请勿复用已公开的练习题）':'Formal exam only (cannot be changed after creation; do not reuse exposed practice questions)',
    '拖拽文件到这里上传':'Drag a file here to upload', '发布到课程面板（学员端可见）':'Publish to the learner course catalog',
    '请联系管理员重置密码':'Contact your administrator to reset your password',
    '该登录方式即将开放':'This sign-in method is not available yet',
    '勾选资料可做精准问答，也可以不勾选直接通用提问。':'Select materials to ask targeted questions, or ask a general question without selecting any.',
    '📚 资料库':'📚 Materials', '只看已选':'Show selected only',
    '🔍 搜索资料标题 / 分级…':'🔍 Search material titles or ratings…',
    '提问，或描述要画的图片…':'Ask a question or describe an image…',
    '根据描述生成图片（火山文生图）':'Generate an image from your description',
    '点击移除':'Remove', '请先勾选左侧资料':'Select materials on the left first',
    '请先生成内容':'Generate content first', '先输入图片描述':'Enter an image description first',
    '你好呀～我是AI 助手 🤖':'Hello! I am your AI assistant 🤖',
    '有任何问题直接问我，我帮你解答。':'Ask me a question and I will help you find an answer.',
    '← 我的项目':'← My projects', '项目总进度':'Overall progress',
    '本学习项目暂无阶段内容，请联系导师在后台补充。':'This project has no stages yet. Contact your instructor to add content.',
    '学习项目':'Learning projects', '由你的导师为你定制的阶段式成长任务，完成后会记入你的学习进度和成绩记录。':'A staged learning plan assigned by your instructor. Your progress and results are recorded as you complete it.',
    '搜索项目名称 / 说明':'Search project names or descriptions', '全部状态':'All statuses',
    '进行中':'In progress', '已完成':'Completed', '暂无符合条件的学习项目':'No learning projects match your filters',
    '两次新密码不一致':'The new passwords do not match', '密码已修改':'Password changed',
    '角色创建成功，欢迎正式进入学习平台':'Your learning profile is ready. Welcome!',
    '先输入一个花名':'Enter a display name first', '请填写岗位':'Enter your position',
    '笔记已保存':'Notes saved', '请先写下学习笔记，再标记完成':'Write a learning note before marking this complete',
    '已收藏':'Added to favorites', '已取消收藏':'Removed from favorites',
    '已点赞':'Liked', '已取消点赞':'Like removed', '保存失败':'Could not save',
    '请先作答':'Enter an answer first', '请至少选一个':'Select at least one option',
    '答对了，已标记掌握':'Correct. Marked as mastered', '还不对，再看看解析':'Not quite. Review the explanation',
    '已标记掌握':'Marked as mastered', '今日打卡成功':'Checked in today',
    '先完成上一阶段':'Complete the previous stage first', '先完成本关所有资料':'Complete all materials in this stage first',
    '作业上传中…':'Uploading assignment…', '作业已提交':'Assignment submitted',
    '反馈已发送，感谢你的建议！':'Feedback sent. Thank you for your suggestion!', '请填写反馈内容':'Enter your feedback',
    '学习任务':'Learning tasks', '学习时长':'Learning time', '成就徽章':'Achievement badges', '连续打卡':'Check-in streak',
    '暂无推送任务':'No tasks assigned', '累计学习时长':'Total learning time',
    '继续加油，保持节奏！':'Keep up the momentum!', '今天开启第一次打卡':'Check in for the first time today',
    '欢迎来到学习平台，':'Welcome to Learning Platform, ',
    '认识学习平台':'Meet the learning platform', '资料学习':'Learning materials', '答题闯关':'Quiz challenge', '成长激励':'Track your growth',
    '这里是你的入职起点。先熟悉公司、岗位和学习规则，再进入正式学习项目。':'Start your onboarding here. Learn about your organization, role, and learning guidelines before beginning your projects.',
    '导师会给你推送专属任务。每个学习包像一个关卡，先学资料，再挑战 Boss 或考试。':'Your instructor assigns learning tasks. Study the materials in each package before taking on a challenge or assessment.',
    '课件、文档、视频、音频都属于资料。系统会记录学习进度，视频看完或文档读完后自动判定。':'Materials include presentations, documents, video, and audio. The platform tracks your progress as you study.',
    '答对题目会攻击怪兽，答错会被反击。错题会进入错题本，方便你回头重练。':'Correct answers advance the challenge; incorrect answers are saved for you to practice again.',
    '经验值、等级头衔、徽章、排行榜、连续打卡和结业证书都会记录你的成长。':'Experience, levels, badges, leaderboards, check-ins, and certificates track your progress.',
    '例如：小橙、星河、北辰':'For example: Sky, River, or Alex',
    '如：运营专员（关系到能力模型 / 学习地图匹配）':'For example: Operations associate (used to match competencies and learning maps)',
    '例如：戴眼镜的卡通女生，橙色短发，微笑':'For example: a smiling cartoon person with glasses and short orange hair',
    '学习内容':'Learning content', '操作体验':'User experience', '其他':'Other',
    '课程、试题、资料相关的问题或建议':'Questions or suggestions about courses, assessments, or materials',
    '界面、流程、功能使用上的问题':'Issues with the interface, workflows, or features', '其它任何想反馈的内容':'Anything else you would like to share',
    '请详细描述你遇到的问题或建议…':'Describe your issue or suggestion…',
    '在这里记录学习笔记…':'Write your learning notes here…',
    '本资料已完成':'Material completed', '保存后记为已学完':'Saving marks this material complete',
    '已保存 ✓':'Saved ✓', '学习中':'In progress',
    '当前浏览器不支持全屏':'This browser does not support full screen',
    '已浏览完资料':'Finished viewing the material', '视频已学习完成':'Video completed',
    '进度保存失败':'Could not save progress', '收起/展开':'Collapse or expand', '展开':'Expand',
    '笔记已保存，学习进度未更新':'Note saved; learning progress was not updated',
    '笔记有未保存的修改':'There are unsaved changes in your note',
    'Word 分页阅读':'Word document pages', '课件翻页预览':'Slide preview',
    '缩小':'Zoom out', '还原':'Reset zoom', '放大':'Zoom in',
    '正在准备预览':'Preparing preview', '浏览器原生 PDF 预览':'Browser PDF preview',
    'PDF 渲染失败，已切换原生预览':'PDF rendering failed; using browser preview',
    'PDF 组件未加载，已切换原生预览':'PDF viewer unavailable; using browser preview',
    'Word 文档不能用浏览器保真预览。直接抽取正文会丢失表格、图片、页眉页脚和版式，所以这里不再显示容易误导的乱版预览。建议把 Word 另存为 PDF 后上传，或在服务器安装 LibreOffice 后自动转换为 PDF 预览。':'Browsers cannot reliably preserve Word formatting in a preview. Save the document as a PDF and upload it, or install LibreOffice on the server to enable conversion to PDF.',
    '可以通过右上角打开或下载。暂不支持该格式直接内嵌预览。':'can be opened or downloaded above. Inline preview is not available for this format.',
    '这段没有可预览数据':'No data to preview in this section', '表格预览失败：':'Spreadsheet preview failed: ',
    '请下载原文件查看':'Download the original file to view it',
    '观看次数':'Views', '点赞次数':'Likes', '收藏次数':'Favorites', '评论数量':'Comments', '学习人数':'Learners',
    '打开后可查看资料正文、附件、视频或音频内容。':'Open to view the material, attachments, video, or audio.',
    '错':'Incorrect', '错题':'Incorrect answer', '试卷':'Assessment', '错题重练':'Retry question', '重新作答…':'Try your answer again…',
    '解析：':'Explanation: ', '暂无解析':'No explanation available', '知道了':'Got it',
    '还没有已掌握的历史错题。':'No mastered questions in your history yet.',
    '暂时没有错题，继续保持。':'No incorrect answers to review. Keep it up!',
    '一级管理员可以查看全部学员，并指定他们归属的二级管理员。':'Primary administrators can view all learners and assign them to an administrator.',
    '管理归属于你的学员账号。':'Manage learner accounts assigned to you.',
    '表格导入目前只能更新已有学员，不能创建新账号。':'Spreadsheet import currently updates existing learners only; it cannot create accounts.',
    '账号':'Account', '角色':'Role', '归属':'Administrator', '未指定':'Not assigned',
    '模板下载失败':'Could not download the template', '正在导入学员名单...':'Importing learner records…', '导入失败':'Import failed',
    '删除该学员？':'Delete this learner?', '新增员工信息':'Add learner', '编辑员工信息':'Edit learner',
    '创建员工学习角色':'Create learner profile', '编辑员工学习角色':'Edit learner profile', '点击上传头像':'Click to upload an avatar',
    '未指定中心':'No division selected', '未设置':'Not set', '新的学员':'New learner', '请选择':'Select an option', '该中心通用':'All departments in this division',
    '员工真实姓名':'Learner’s full name', '如：S009':'For example: S009', '可用工号 / 手机号 / 姓名登录':'Sign in with employee ID, phone number, or name',
    '如：13800000000':'For example: 13800000000', '如：运营专员':'For example: Operations associate', '如：初级 / P3':'For example: Junior / P3',
    '不填则不修改密码':'Leave blank to keep the current password', '已保存员工信息':'Learner details saved',
    '保存失败：':'Could not save: ', '删除失败：':'Could not delete: ', '删除失败':'Could not delete',
    '当前管理员密码不正确':'The current administrator password is incorrect',
    '验证失败次数过多，请稍后再试':'Too many failed attempts. Please try again later',
    '确认强制删除':'Confirm permanent deletion', '该学习项目':'this learning project', '该学习地图':'this learning map',
    '删除后会同时清除相关学习记录，且不可恢复。':'Deleting this item also permanently removes its related learning records.',
    '请输入当前管理员密码以确认：':'Enter your current administrator password to confirm:',
    '请输入当前管理员密码':'Enter your current administrator password',
    '勾选':'Select', '可进入并编辑的板块（一级管理员始终拥有全部权限）：':'modules that this administrator can access and edit (the primary administrator always has full access):',
    '拥有全部权限':'Full access', '暂未授权任何板块':'No modules granted', '权限已保存':'Permissions saved',
    '以下现有权限没有对应开关，保存时会保留：':'The following existing permissions have no switches here and will be retained:',
    '二级管理员 · 可编辑板块':'Level 2 administrator · editable modules',
    '三级管理员 · 可编辑板块':'Level 3 administrator · editable modules',
    '四级管理员 · 可编辑板块':'Level 4 administrator · editable modules',
    '删除该管理员？其名下学员也会一并删除。':'Delete this administrator and all learners assigned to them?',
    '学员身份':'Learner profile', '未设置中心':'No division set', '未设置部门':'No department set', '未设置岗位':'No position set',
    '🔍 输入工号 / 姓名 / 账号':'🔍 Enter an employee ID, name, or account',
    '已选择：':'Selected: ', '请先搜索并选择要设为管理员的人':'Search for and select a person first',
    '管理员权限已更新':'Administrator access updated', '前台显示花名':'Display name shown to learners',
    '如：A002':'For example: A002', '一般与工号保持一致':'Usually the same as the employee ID',
    '管理员本人就是一份学员档案：前台学习、排行榜、学习地图匹配都使用这个工号和组织信息。':'The administrator also has a learner profile. Learning, leaderboards, and map matching use this employee ID and organization details.',
    '当前登录账号':'Current account', '管理员本人即学员':'Administrators also have learner profiles',
    '思考中…':'Thinking…', '🎨 正在生成图片…':'🎨 Generating image…',
    '🎨 正在用火山文生图绘制…（约十几秒）':'🎨 Generating image…',
    '没有生成图片，换个描述再试～':'No image was generated. Try a different description.',
    '(无回答)':'(No response)', '出错了：':'Error: ', '生成失败：':'Generation failed: ',
    '这是为你生成的图片：':'Here is the generated image:',
    'AI 生成图':'AI-generated image',
    '🔔 这个问题资料里暂时没覆盖，我已帮你转给带教导师/管理员补充啦～回头可在左侧「我的提问」看答复。':'🔔 This question is not covered by the materials yet. It has been sent to an instructor or administrator for follow-up.',
    '设为首页精品课程（16:9 卡片）':'Feature on the home page (16:9 card)'
  };
  window.lpHasPhrase = function (s) { return Object.prototype.hasOwnProperty.call(phrases, s); };
  window.lpTranslate = function (s) { return language === 'en' ? phrases[s] || s : s; };
  const navigation = {
    '学习中心':'Learning center', '管理后台':'Administration', '知识库':'Knowledge base', '教学设计':'Learning design', '平台运营':'Operations', '运营':'Operations',
    '数据看板':'Dashboard', '考核中心':'Assessments', '学习资料':'Materials', '考试题库':'Question bank', '文化爬塔':'Culture challenge',
    '能力模型':'Competency model', '布置学习项目':'Assign learning projects', '学习地图设计':'Learning map design', '匹配能力模型':'Assign competencies',
    '学员管理':'Learners', '管理员与权限':'Administrators & permissions', '组织架构':'Organization', '成长成就':'Achievements',
    '问题反馈':'Feedback', '操作日志':'Activity log', '公司介绍':'About the organization', '成长首页':'Home',
    '学习项目':'Learning projects', '学习地图':'Learning maps', 'AI 助手':'AI assistant', '关于公司':'About the organization', '文化题库':'Culture question bank', '训战题库':'Training question bank', '学习包':'Learning packages'
  };
  window.lpTranslateNavigation = function (value) { return language === 'en' && navigation[value] ? navigation[value] : value; };
  let language = localStorage.getItem('learning-platform-language') === 'en' ? 'en' : 'zh';
  function renderLanguage() {
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    document.querySelectorAll('[data-i18n]').forEach(el => { const next = messages[language][el.dataset.i18n]; if (next && el.textContent !== next) el.textContent = next; });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => { const next = messages[language][el.dataset.i18nPlaceholder]; if (next && el.placeholder !== next) el.placeholder = next; });
    document.querySelectorAll('[data-i18n-template]').forEach(el => {
      const d=el.dataset, en=language === 'en'; let next='';
      const n=Number(d.n)||0, points=Number(d.points)||0, max=Number(d.max)||0, used=Number(d.used)||0, minutes=Number(d.minutes)||0;
      if (d.i18nTemplate === 'question-number') next=en ? 'Question '+n : '第'+n+'题';
      else if (d.i18nTemplate === 'tower-title') { const topic=d.topic||''; next=d.kind==='elevator' ? ((d.icon||'')+' '+topic+(en?' tower':'电梯塔')) : d.kind==='ranking' ? (en?'🏆 Leaderboard · '+topic:'🏆 英雄榜 · '+topic) : (en?'Learning Platform · '+topic+' challenge':'学习平台'+topic+'爬塔'); }
      else if (d.i18nTemplate === 'tower-floor-name') next=en ? (d.name==='第 '+n+' 层'?'Floor '+n:window.lpTranslate(d.name||'')) : (d.name||'');
      else if (d.i18nTemplate === 'tower-seconds') next=en ? n+' '+(n===1?'second':'seconds') : n+' 秒';
      else if (d.i18nTemplate === 'tower-status') { const states=en ? {ready:'Ready to start',playing:'Answering…',resume:'Continuing from floor '+n,rise:'Reached floor '+n+'!',timeout:'Time is up',wrong:'Incorrect answer',finished:'Reached floor '+n} : {ready:'准备出发',playing:'答题中…',resume:'从 '+n+' 层继续挑战',rise:'上升到 '+n+' 层！',timeout:'超时，挑战结束',wrong:'答错，挑战结束',finished:n>0?'到达 '+n+' 层':'停在 0 层'}; next=states[d.status]||states.ready; }
      else if (d.i18nTemplate === 'tower-tip') { const tips=en?{culture:'think about your values',policy:'check the policy handbook',product:'recall the product benefits'}:{culture:'从价值观出发',policy:'对照制度手册',product:'回忆产品卖点'}; next=en?'💡 Tip: '+tips[d.kind]+', and trust your judgment.':'💡 答题小贴士：'+tips[d.kind]+'，相信你的判断~'; }
      else if (d.i18nTemplate === 'tower-result-title') { const name=d.name||'',floorName=en ? (name==='第 '+n+' 层'?'Floor '+n:window.lpTranslate(name)) : name; next=en?'Reached floor '+n+(name?' · '+floorName:''):'本次爬到 '+n+' 层'+(name?' · '+floorName:''); }
      else if (d.i18nTemplate === 'tower-result-record') next=d.best==='1'?(en?'🎊 New personal best! Your XP has been updated.':'🎊 刷新个人纪录！经验已更新'):(en?'Personal best: floor '+n+'. Keep climbing!':'个人最高 '+n+' 层，继续冲刺更高层');
      else if (d.i18nTemplate === 'tower-result-wrong') next=en?'❌ Stopped at “'+(d.stem||'')+'”'+(d.timeout==='1'?' (time expired)':'')+'. Added to your review list.':'❌ 卡在「'+(d.stem||'')+'」'+(d.timeout==='1'?'（超时）':'')+'，已加入错题本';
      else if (d.i18nTemplate === 'tower-again') next=en?'Try again ('+n+' left)':'再来一次（剩 '+n+' 次）';
      else if (d.i18nTemplate === 'tower-ranking-score') next=en?n+'F · '+points+' points':n+'F · '+points+'分';
      else if (d.i18nTemplate === 'tower-streak') next=en ? n+' '+(n===1?'question':'questions') : n+' 题';
      else if (d.i18nTemplate === 'tower-question-count') next=en ? n+' '+(d.topic||'')+' '+(n===1?'question':'questions')+' · Timed answers' : '共 '+n+' 道'+(d.topic||'')+'题 · 限时作答';
      else if (d.i18nTemplate === 'tower-personal-best') next=en ? 'Best: floor '+points+' · Current checkpoint: floor '+used+' · Attempts left today: '+n : '我的最高纪录：'+points+' 层　·　当前卡点：'+used+' 层　·　今日剩余 '+n+' 次';
      else if (d.i18nTemplate === 'tower-attempts') next=en ? 'Attempts left today ('+(d.topic||'')+'): '+n+' / '+max+' · '+points+' XP per new floor' : '今日「'+(d.topic||'')+'」剩余挑战：'+n+' / '+max+' 次　·　每层 '+points+' 经验（刷新更高层才计）';
      else if (d.i18nTemplate === 'competency-unassigned') next=en ? 'Your instructor has not assigned competencies for your position ('+(d.role||'')+') yet. Please check back later.' : '导师还没有为你的岗位（'+(d.role||'')+'）配置能力模型，回头再来看看～';
      else if (d.i18nTemplate === 'question-meta') {
        const types=en ? {single:'Single choice',multi:'Multiple choice',judge:'True / false',essay:'Written answer'} : {single:'单选',multi:'多选',judge:'判断',essay:'问答'};
        next=en ? '['+(types[d.type] || d.type)+' · '+points+' points]' : '['+(types[d.type] || d.type)+' · '+points+'分]';
      } else if (d.i18nTemplate === 'quiz-summary') {
        next=en ? n+' questions · '+points+' points · '+(d.exam==='1' ? 'Time limit: '+minutes+' minutes; leaving the page is recorded'+(max>0?' · Attempt '+used+' of '+max:'') : 'Submit your answers when finished') : '共 '+n+' 题 · 满分 '+points+' 分 · '+(d.exam==='1' ? '限时 '+minutes+' 分钟，切出页面会记录'+(max>0?' · 本场限考 '+max+' 次，这是第 '+used+' 次':'') : '答完点底部「提交批阅」');
      } else if (d.i18nTemplate === 'remaining-attempts') next=en ? 'Time remaining'+(max>0?' · '+(max-used)+' attempts left':'') : '考试倒计时'+(max>0?' · 剩余 '+(max-used)+' 次':'');
      else if (d.i18nTemplate === 'culture-topic') next=(d.icon || '')+' '+(d.topic || '')+(en ? ' question bank' : '题库');
      else if (d.i18nTemplate === 'culture-add') next=en ? '+ Add question: '+(d.topic || '') : '+ 新增'+(d.topic || '')+'题';
      else if (d.i18nTemplate === 'culture-count') next=en ? (d.topic || '')+' question bank · '+n+' '+(n===1?'question':'questions') : '「'+(d.topic || '')+'」题库 · 共 '+n+' 题';
      else if (d.i18nTemplate === 'culture-empty') next=en ? 'No questions in '+(d.topic || '')+'. Add one or import a spreadsheet.' : '「'+(d.topic || '')+'」题库还没有题目，点击右上角「新增'+(d.topic || '')+'题」，或上传表格批量导入。';
      else if (d.i18nTemplate === 'dashboard-scope') {
        const type=d.type==='lmap' ? (en?'Learning map':'学习地图') : (en?'Learning project':'学习项目');
        const center=d.center==='all' ? (en?'All divisions':'全部中心') : d.center;
        const obj=d.object || (en?'All':'全部');
        next=en ? 'Choose a type, division, project or map, and learners to track learning, assignments, and assessments. Current scope: '+type+' · '+center+' · '+obj : '选 类型 → 中心 → 具体对象 → 学员，追踪到具体项目/地图/学员的学习、作业、考试。当前：'+type+' · '+center+' · '+obj;
      }
      else if (d.i18nTemplate === 'dashboard-students') next=en ? '👥 '+(n?n+' learners (comparison)':'Learner analysis') : '👥 '+(n?n+' 名学员（对比）':'学员分析');
      else if (d.i18nTemplate === 'feedback-summary') { const unread=Number(d.unread)||0; next=en ? 'Learner feedback (primary administrators only): '+n+' total'+(unread?', '+unread+' unread':'')+'. Select an item to view the submitter.' : '学员提交的反馈（仅一级管理员可见）。共 '+n+' 条'+(unread?'，'+unread+' 条未读':'')+'。点任意一条可查看提交人详情。'; }
      else if (d.i18nTemplate === 'dashboard-participants') next=en ? n+' '+(n===1?'participant':'participants') : '参与 '+n+' 人';
      else if (d.i18nTemplate === 'dashboard-pending') next=en ? n+' awaiting review' : '待批阅 '+n+' 份';
      else if (d.i18nTemplate === 'dashboard-distribution') next=en ? 'Status distribution ('+n+')' : '状态分布（'+n+' 人）';
      else if (d.i18nTemplate === 'assessment-pass-score') next=en ? 'Passing score: '+n+'%' : '通过线 '+n+'%';
      else if (d.i18nTemplate === 'pass-line') next=en ? 'Passing score: '+points : '通过线 '+points+' 分';
      else if (d.i18nTemplate === 'grading-source') {
        next=d.ai==='1' ? (en ? 'Graded by '+(d.provider || 'AI') : '由 '+(d.provider || '大模型')+' 自动批阅') : (d.exam==='1' ? (en ? 'Graded on the server (written answers may use simulated grading)' : '服务端批阅（问答题可能使用模拟评分）') : (en ? 'Simulated grading. Configure an AI provider for AI grading.' : '本地模拟批阅，配置任一大模型 key 后可真实 AI 批阅'));
      }
      else if (d.i18nTemplate === 'attempts-exhausted') next=en ? 'No attempts left ('+used+'/'+max+'). Contact your administrator if you need another attempt.' : '本场考试次数已用完（'+used+'/'+max+'），如需补考请联系管理员。';
      else if (d.i18nTemplate === 'selected-materials') next=en ? n+' selected' : '已选 '+n+' 份';
      else if (d.i18nTemplate === 'project-list-count') next=en ? n+' '+(n===1?'project':'projects') : '共 '+n+' 个项目';
      else if (d.i18nTemplate === 'project-card-stages') next=en ? n+' '+(n===1?'stage':'stages') : n+' 阶段';
      else if (d.i18nTemplate === 'project-card-progress') next=en ? 'Progress '+points+'%' : '进度 '+points+'%';
      else if (d.i18nTemplate === 'home-tasks-done') next=en ? n+' '+(n===1?'task':'tasks')+' completed' : '已完成 '+n+' 个任务';
      else if (d.i18nTemplate === 'home-badges-percent') next=en ? n+'% of achievements unlocked' : '已解锁 '+n+'% 成就';
      else if (d.i18nTemplate === 'home-badges-count') next=en ? used+'/'+(Number(d.total)||0)+' unlocked' : used+'/'+(Number(d.total)||0)+' 已解锁';
      else if (d.i18nTemplate === 'deck-page') next=en ? 'Page '+n+' / '+(Number(d.total)||0) : '第 '+n+' / '+(Number(d.total)||0)+' 页';
      else if (d.i18nTemplate === 'sheet-range') next=en ? 'From row '+n+' · 40 rows per page · up to 30 columns' : '第 '+n+' 行起 · 单次 40 行 · 最多显示 30 列';
      else if (d.i18nTemplate === 'wrong-tab') next=en ? (d.history==='1'?'History':'To review')+' ('+n+')' : (d.history==='1'?'历史错题':'错题')+' ('+n+')';
      else if (d.i18nTemplate === 'wrong-meta') {
        const types=en?{single:'Single choice',multi:'Multiple choice',judge:'True / false',essay:'Written answer'}:{single:'单选',multi:'多选',judge:'判断',essay:'问答'};
        const kind=types[d.type]||(en?'Question':'题'),date=d.date||'';
        next=en ? kind+' · '+n+' incorrect '+(n===1?'attempt':'attempts')+' · '+(d.history==='1'?'Mastered ':'Last attempt ')+date : kind+' · 错 '+n+' 次 · '+(d.history==='1'?'掌握于 ':'最近 ')+date;
      }
      else if (d.i18nTemplate === 'learner-project-count') next=en ? n+' '+(n===1?'project':'projects')+' assigned' : '已推送 '+n+' 项学习项目';
      else if (d.i18nTemplate === 'admin-tier') next=en ? (n===1?'Primary administrator':'Level '+n+' administrator') : ({1:'一级管理员',2:'二级管理员',3:'三级管理员',4:'四级管理员'}[n]||'管理员');
      else if (d.i18nTemplate === 'editable-count') next=en ? n+' editable '+(n===1?'module':'modules') : '可编辑 '+n+' 个板块';
      else if (d.i18nTemplate === 'admin-count') next=en ? n+' '+(n===1?'person':'people') : n+' 人';
      else if (d.i18nTemplate === 'admin-assigned-count') next=en ? n+' assigned '+(n===1?'learner':'learners') : '管辖 '+n+' 名学员';
      else if (d.i18nTemplate === 'project-count') { const total=Number(d.total)||0; next=en ? n+' '+(n===1?'stage':'stages')+' · '+total+' '+(total===1?'item':'items') : n+' 个阶段 · '+total+' 个内容'; }
      else if (d.i18nTemplate === 'project-stage') next=en ? 'Stage '+n+' · ' : '阶段 '+n+' · ';
      else if (d.i18nTemplate === 'project-stage-meta') {
        const mats=Number(d.materials)||0, quizzes=Number(d.quizzes)||0, parts=[];
        if(mats) parts.push(en ? mats+' '+(mats===1?'material':'materials') : '资料 '+mats);
        if(quizzes) parts.push(en ? quizzes+' '+(quizzes===1?'assessment':'assessments') : '考试 '+quizzes);
        next=parts.length ? parts.join(' · ') : (en ? 'No content yet' : '未配置内容');
      }
      else if (d.i18nTemplate === 'project-stage-status') {
        const states=en ? {done:'Completed',started:'In progress',pending:'Not started'} : {done:'已完成',started:'进行中',pending:'未开始'};
        next=states[d.status]+' · '+used+'/'+(Number(d.total)||0);
      }
      if (next && el.textContent !== next) el.textContent=next;
    });
    document.querySelectorAll('[data-i18n-code]').forEach(el => { const pair=(window.LP_STATIC_TEXT || {})[el.dataset.i18nCode]; if (!pair) return; const next=pair[language === 'en' ? 1 : 0]; if (el.textContent !== next) el.textContent=next; });
    document.querySelectorAll('[data-i18n-navigation]').forEach(el => { const next=window.lpTranslateNavigation(el.dataset.i18nNavigation); if(el.textContent!==next)el.textContent=next; });
    document.querySelectorAll('[data-i18n-phrase]').forEach(el => { const source=el.dataset.i18nPhrase; const next=language === 'en' ? phrases[source] || source : source; if (el.textContent !== next) el.textContent=next; });
    document.querySelectorAll('[data-i18n-title-phrase]').forEach(el => { const source=el.dataset.i18nTitlePhrase; const next=language === 'en' ? phrases[source] || source : source; if (el.title !== next) el.title=next; });
    document.querySelectorAll('[data-i18n-alt-phrase]').forEach(el => { const source=el.dataset.i18nAltPhrase; const next=language === 'en' ? phrases[source] || source : source; if (el.alt !== next) el.alt=next; });
    document.querySelectorAll('[data-i18n-placeholder-phrase]').forEach(el => { const source=el.dataset.i18nPlaceholderPhrase; const next=language === 'en' ? phrases[source] || source : source; if (el.placeholder !== next) el.placeholder=next; });
  }
  document.querySelectorAll('[data-language-switch]').forEach(el => el.addEventListener('click', () => {
    language = language === 'zh' ? 'en' : 'zh';
    localStorage.setItem('learning-platform-language', language);
    renderLanguage();
    window.dispatchEvent(new Event('learning-language-change'));
  }));
  let scheduled = false;
  new MutationObserver(function () {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () { scheduled = false; renderLanguage(); });
  }).observe(document.body, {childList:true, subtree:true});
  renderLanguage();
})();
