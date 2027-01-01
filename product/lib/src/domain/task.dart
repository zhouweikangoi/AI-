/// 领域模型：与 UI、存储、同步解耦的纯 Dart 层。
/// 这里定义的字段就是跨设备接续的契约；存储或传输格式变化时先改这里和测试。
library;

enum DeviceKind { phone, tablet, desktop }

enum MaterialKind { pdf, image, audio, note }

enum AnnotationKind { highlight, note, ink }

const deviceLabels = {
  DeviceKind.phone: '手机',
  DeviceKind.tablet: '平板',
  DeviceKind.desktop: '电脑',
};

/// 相对页面的归一化矩形（0..1），换设备、换缩放后仍落在同一处。
class RectD {
  const RectD(this.x, this.y, this.w, this.h);

  final double x;
  final double y;
  final double w;
  final double h;

  Map<String, dynamic> toJson() => {'x': x, 'y': y, 'w': w, 'h': h};

  factory RectD.fromJson(Map<String, dynamic> json) => RectD(
        (json['x'] as num?)?.toDouble() ?? 0,
        (json['y'] as num?)?.toDouble() ?? 0,
        (json['w'] as num?)?.toDouble() ?? 0,
        (json['h'] as num?)?.toDouble() ?? 0,
      );
}

/// 断点定位：材料 + 页/段/秒，三者各自独立，换端后精确恢复。
class Anchor {
  const Anchor({
    required this.materialId,
    this.page,
    this.paragraph,
    this.timestamp,
  });

  final String materialId;
  final int? page;
  final int? paragraph;
  final double? timestamp;

  Map<String, dynamic> toJson() => {
        'materialId': materialId,
        if (page != null) 'page': page,
        if (paragraph != null) 'paragraph': paragraph,
        if (timestamp != null) 'timestamp': timestamp,
      };

  factory Anchor.fromJson(Map<String, dynamic> json) => Anchor(
        materialId: json['materialId'] as String? ?? '',
        page: (json['page'] as num?)?.toInt(),
        paragraph: (json['paragraph'] as num?)?.toInt(),
        timestamp: (json['timestamp'] as num?)?.toDouble(),
      );

  @override
  bool operator ==(Object other) =>
      other is Anchor &&
      other.materialId == materialId &&
      other.page == page &&
      other.paragraph == paragraph &&
      other.timestamp == timestamp;

  @override
  int get hashCode => Object.hash(materialId, page, paragraph, timestamp);
}

/// 一篇文章的文献信息；由 PDF 元数据初始化，可手动补全。
class Citation {
  const Citation({
    this.authors = '',
    this.title = '',
    this.year = '',
    this.source = '',
    this.doi = '',
    this.url = '',
  });

  final String authors;
  final String title;
  final String year;
  final String source;
  final String doi;
  final String url;

  bool get isEmpty =>
      authors.trim().isEmpty &&
      title.trim().isEmpty &&
      year.trim().isEmpty &&
      source.trim().isEmpty &&
      doi.trim().isEmpty &&
      url.trim().isEmpty;

  /// 列表里的一行摘要：作者 · 年份 · 出处，缺哪项就跳过哪项。
  String get label => [authors, year, source]
      .map((part) => part.trim())
      .where((part) => part.isNotEmpty)
      .join(' · ');

  Citation copyWith({
    String? authors,
    String? title,
    String? year,
    String? source,
    String? doi,
    String? url,
  }) =>
      Citation(
        authors: authors ?? this.authors,
        title: title ?? this.title,
        year: year ?? this.year,
        source: source ?? this.source,
        doi: doi ?? this.doi,
        url: url ?? this.url,
      );

  Map<String, dynamic> toJson() => {
        'authors': authors,
        'title': title,
        'year': year,
        'source': source,
        'doi': doi,
        'url': url,
      };

  factory Citation.fromJson(Map<String, dynamic> json) => Citation(
        authors: json['authors'] as String? ?? '',
        title: json['title'] as String? ?? '',
        year: json['year'] as String? ?? '',
        source: json['source'] as String? ?? '',
        doi: json['doi'] as String? ?? '',
        url: json['url'] as String? ?? '',
      );
}

/// 转写句：录音里的一句话，带起止秒数，点句即回听。
class TranscriptSegment {
  const TranscriptSegment({
    required this.id,
    required this.start,
    required this.end,
    required this.text,
  });

  final String id;
  final double start;
  final double end;
  final String text;

  Map<String, dynamic> toJson() =>
      {'id': id, 'start': start, 'end': end, 'text': text};

  factory TranscriptSegment.fromJson(Map<String, dynamic> json) =>
      TranscriptSegment(
        id: json['id'] as String? ?? '',
        start: (json['start'] as num?)?.toDouble() ?? 0,
        end: (json['end'] as num?)?.toDouble() ?? 0,
        text: json['text'] as String? ?? '',
      );
}

/// 材料：PDF、图片、录音或纯笔记。
/// 文件本体不入库，只保存应用私有目录内的相对路径与内容指纹。
class StudyMaterial {
  const StudyMaterial({
    required this.id,
    required this.kind,
    required this.name,
    this.page,
    this.pageCount,
    this.paragraph,
    this.timestamp,
    this.fingerprint = '',
    this.filePath,
    this.citation,
    this.duration,
    this.transcript = const [],
    this.note = '',
    this.source,
    this.pageOffset = 0,
  });

  final String id;
  final MaterialKind kind;
  final String name;

  /// 最后读到的页；PDF 导入时为 1，图片为空。
  final int? page;

  /// 总页数；导入时读一次存下来，列表不必每次打开文件。
  final int? pageCount;
  final int? paragraph;
  final double? timestamp;
  final String fingerprint;
  final String? filePath;
  final Citation? citation;
  final double? duration;
  final List<TranscriptSegment> transcript;

  /// 纯笔记材料的正文；PDF、图片、录音留空。
  final String note;

  /// record / import / manual
  final String? source;

  /// 纸质页码对齐偏移：PDF 第 N 页对应纸质第 N - pageOffset 页（offset = PDF页 - 纸质页）。
  /// 扫描版教材前面常有目录、前言等不计入纸质页码的部分；对齐后跳页、续读都按纸质页显示。
  /// 0 表示未对齐，界面只显示 PDF 页码。
  final int pageOffset;

  StudyMaterial copyWith({
    String? name,
    int? page,
    int? pageCount,
    int? paragraph,
    double? timestamp,
    String? fingerprint,
    String? filePath,
    Citation? citation,
    double? duration,
    List<TranscriptSegment>? transcript,
    String? note,
    int? pageOffset,
  }) =>
      StudyMaterial(
        id: id,
        kind: kind,
        name: name ?? this.name,
        page: page ?? this.page,
        pageCount: pageCount ?? this.pageCount,
        paragraph: paragraph ?? this.paragraph,
        timestamp: timestamp ?? this.timestamp,
        fingerprint: fingerprint ?? this.fingerprint,
        filePath: filePath ?? this.filePath,
        citation: citation ?? this.citation,
        duration: duration ?? this.duration,
        transcript: transcript ?? this.transcript,
        note: note ?? this.note,
        pageOffset: pageOffset ?? this.pageOffset,
        source: source,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'kind': kind.name,
        'name': name,
        if (page != null) 'page': page,
        if (pageCount != null) 'pageCount': pageCount,
        if (paragraph != null) 'paragraph': paragraph,
        if (timestamp != null) 'timestamp': timestamp,
        'fingerprint': fingerprint,
        if (filePath != null) 'filePath': filePath,
        if (citation != null) 'citation': citation!.toJson(),
        if (duration != null) 'duration': duration,
        'transcript': transcript.map((e) => e.toJson()).toList(),
        if (note.isNotEmpty) 'note': note,
        if (source != null) 'source': source,
        if (pageOffset != 0) 'pageOffset': pageOffset,
      };

  factory StudyMaterial.fromJson(Map<String, dynamic> json) => StudyMaterial(
        id: json['id'] as String? ?? '',
        kind: MaterialKind.values.firstWhere(
          (v) => v.name == json['kind'],
          orElse: () => MaterialKind.note,
        ),
        name: json['name'] as String? ?? '',
        page: (json['page'] as num?)?.toInt(),
        pageCount: (json['pageCount'] as num?)?.toInt(),
        paragraph: (json['paragraph'] as num?)?.toInt(),
        timestamp: (json['timestamp'] as num?)?.toDouble(),
        fingerprint: json['fingerprint'] as String? ?? '',
        filePath: json['filePath'] as String?,
        citation: json['citation'] is Map<String, dynamic>
            ? Citation.fromJson(json['citation'] as Map<String, dynamic>)
            : null,
        duration: (json['duration'] as num?)?.toDouble(),
        transcript: (json['transcript'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(TranscriptSegment.fromJson)
                .toList() ??
            const [],
        note: json['note'] as String? ?? '',
        source: json['source'] as String?,
        pageOffset: (json['pageOffset'] as num?)?.toInt() ?? 0,
      );
}

/// PDF 页码 → 纸质页码；未对齐（offset == 0）或落在正文之前（目录、封面）返回 null。
int? physicalPageOf(int pdfPage, int offset) {
  if (offset == 0) return null;
  final physical = pdfPage - offset;
  return physical >= 1 ? physical : null;
}

/// 纸质页码 → PDF 页码；未对齐时返回 null。
int? pdfPageFromPhysical(int physicalPage, int offset) {
  if (offset == 0) return null;
  return physicalPage + offset;
}

/// 批注：高亮、段落笔记、手写。删除用墓碑，避免另一台设备把已删批注合并回来。
class Annotation {
  const Annotation({
    required this.id,
    required this.materialId,
    required this.page,
    required this.kind,
    required this.color,
    this.paragraph,
    this.quote,
    this.note,
    this.rects = const [],
    this.points = const [],
    required this.createdAt,
    required this.updatedAt,
    this.deleted = false,
  });

  final String id;
  final String materialId;
  final int page;
  final int? paragraph;
  final AnnotationKind kind;
  final String color;
  final String? quote;
  final String? note;
  final List<RectD> rects;
  final List<OffsetD> points;
  final DateTime createdAt;
  final DateTime updatedAt;
  final bool deleted;

  Annotation copyWith({
    String? note,
    bool? deleted,
    DateTime? updatedAt,
  }) =>
      Annotation(
        id: id,
        materialId: materialId,
        page: page,
        paragraph: paragraph,
        kind: kind,
        color: color,
        quote: quote,
        note: note ?? this.note,
        rects: rects,
        points: points,
        createdAt: createdAt,
        updatedAt: updatedAt ?? this.updatedAt,
        deleted: deleted ?? this.deleted,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'materialId': materialId,
        'page': page,
        if (paragraph != null) 'paragraph': paragraph,
        'kind': kind.name,
        'color': color,
        if (quote != null) 'quote': quote,
        if (note != null) 'note': note,
        'rects': rects.map((e) => e.toJson()).toList(),
        'points': points.map((e) => e.toJson()).toList(),
        'createdAt': createdAt.toUtc().toIso8601String(),
        'updatedAt': updatedAt.toUtc().toIso8601String(),
        'deleted': deleted,
      };

  factory Annotation.fromJson(Map<String, dynamic> json) => Annotation(
        id: json['id'] as String? ?? '',
        materialId: json['materialId'] as String? ?? '',
        page: (json['page'] as num?)?.toInt() ?? 1,
        paragraph: (json['paragraph'] as num?)?.toInt(),
        kind: AnnotationKind.values.firstWhere(
          (v) => v.name == json['kind'],
          orElse: () => AnnotationKind.highlight,
        ),
        color: json['color'] as String? ?? '#fcd34d',
        quote: json['quote'] as String?,
        note: json['note'] as String?,
        rects: (json['rects'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(RectD.fromJson)
                .toList() ??
            const [],
        points: (json['points'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(OffsetD.fromJson)
                .toList() ??
            const [],
        createdAt: _parseTime(json['createdAt']),
        updatedAt: _parseTime(json['updatedAt']),
        deleted: json['deleted'] as bool? ?? false,
      );
}

class OffsetD {
  const OffsetD(this.x, this.y);

  final double x;
  final double y;

  Map<String, dynamic> toJson() => {'x': x, 'y': y};

  factory OffsetD.fromJson(Map<String, dynamic> json) => OffsetD(
        (json['x'] as num?)?.toDouble() ?? 0,
        (json['y'] as num?)?.toDouble() ?? 0,
      );
}

class Progress {
  const Progress({
    required this.note,
    required this.updatedAt,
    this.anchor,
    this.lastDevice = DeviceKind.desktop,
  });

  final String note;
  final Anchor? anchor;
  final DateTime updatedAt;
  final DeviceKind lastDevice;

  Progress copyWith({
    String? note,
    Anchor? anchor,
    bool clearAnchor = false,
    DateTime? updatedAt,
    DeviceKind? lastDevice,
  }) =>
      Progress(
        note: note ?? this.note,
        anchor: clearAnchor ? null : (anchor ?? this.anchor),
        updatedAt: updatedAt ?? this.updatedAt,
        lastDevice: lastDevice ?? this.lastDevice,
      );

  Map<String, dynamic> toJson() => {
        'note': note,
        if (anchor != null) 'anchor': anchor!.toJson(),
        'updatedAt': updatedAt.toUtc().toIso8601String(),
        'lastDevice': lastDevice.name,
      };

  factory Progress.fromJson(Map<String, dynamic> json) => Progress(
        note: json['note'] as String? ?? '',
        anchor: json['anchor'] is Map<String, dynamic>
            ? Anchor.fromJson(json['anchor'] as Map<String, dynamic>)
            : null,
        updatedAt: _parseTime(json['updatedAt']),
        lastDevice: DeviceKind.values.firstWhere(
          (v) => v.name == json['lastDevice'],
          orElse: () => DeviceKind.desktop,
        ),
      );
}

/// 一个学习任务就是一份可接续的现场。
class Task {
  const Task({
    required this.id,
    required this.title,
    required this.description,
    required this.materials,
    required this.annotations,
    required this.nextSteps,
    required this.nextStepsDone,
    required this.progress,
    required this.createdAt,
    required this.updatedAt,
    this.course,
    this.dueAt,
    this.deleted = false,
  });

  final String id;
  final String title;
  final String? course;

  /// 本地自然日 YYYY-MM-DD；为空表示没有截止日期。
  final String? dueAt;
  final String description;
  final List<StudyMaterial> materials;
  final List<Annotation> annotations;
  final List<String> nextSteps;
  final List<String> nextStepsDone;
  final Progress progress;
  final bool deleted;
  final DateTime createdAt;
  final DateTime updatedAt;

  factory Task.create({
    required String id,
    required DateTime now,
    String title = '未命名任务',
    String description = '',
    String? course,
    String? dueAt,
  }) =>
      Task(
        id: id,
        title: title.trim().isEmpty ? '未命名任务' : title.trim(),
        description: description,
        course: course,
        dueAt: dueAt,
        materials: const [],
        annotations: const [],
        nextSteps: const [],
        nextStepsDone: const [],
        progress: Progress(note: '', updatedAt: now),
        createdAt: now,
        updatedAt: now,
      );

  List<Annotation> get liveAnnotations =>
      annotations.where((a) => !a.deleted).toList();

  StudyMaterial? materialById(String id) {
    for (final material in materials) {
      if (material.id == id) return material;
    }
    return null;
  }

  /// 记录阅读位置：材料页码、音频秒数与进度锚点必须一起变，二者分叉就接续不上了。
  /// 材料已被移除时原样返回，不留下指向空材料的锚点。
  ///
  /// [page] 与 [timestamp] 各自可选：PDF 只传页码，录音只传秒数。
  Task withReadingPosition({
    required String materialId,
    int? page,
    double? timestamp,
    required DateTime now,
    DeviceKind? device,
  }) {
    final material = materialById(materialId);
    if (material == null) return this;
    final nextPage = page ?? material.page;
    final nextTimestamp = timestamp ?? material.timestamp;
    return copyWith(
      materials: [
        for (final item in materials)
          if (item.id == materialId)
            item.copyWith(page: nextPage, timestamp: nextTimestamp)
          else
            item,
      ],
      progress: progress.copyWith(
        anchor: Anchor(
          materialId: materialId,
          page: nextPage,
          timestamp: nextTimestamp,
        ),
        updatedAt: now,
        lastDevice: device,
      ),
      updatedAt: now,
    );
  }

  /// 用新版本替换同一份材料（改名、改笔记、改引用、改转写都走这里）。
  Task withMaterial(StudyMaterial material, {required DateTime now}) {
    if (materialById(material.id) == null) return this;
    return copyWith(
      materials: [
        for (final item in materials)
          if (item.id == material.id) material else item,
      ],
      updatedAt: now,
    );
  }

  Task copyWith({
    String? title,
    String? course,
    bool clearCourse = false,
    String? dueAt,
    bool clearDueAt = false,
    String? description,
    List<StudyMaterial>? materials,
    List<Annotation>? annotations,
    List<String>? nextSteps,
    List<String>? nextStepsDone,
    Progress? progress,
    bool? deleted,
    DateTime? updatedAt,
  }) =>
      Task(
        id: id,
        title: title ?? this.title,
        course: clearCourse ? null : (course ?? this.course),
        dueAt: clearDueAt ? null : (dueAt ?? this.dueAt),
        description: description ?? this.description,
        materials: materials ?? this.materials,
        annotations: annotations ?? this.annotations,
        nextSteps: nextSteps ?? this.nextSteps,
        nextStepsDone: nextStepsDone ?? this.nextStepsDone,
        progress: progress ?? this.progress,
        deleted: deleted ?? this.deleted,
        createdAt: createdAt,
        updatedAt: updatedAt ?? this.updatedAt,
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'title': title,
        if (course != null) 'course': course,
        if (dueAt != null) 'dueAt': dueAt,
        'description': description,
        'materials': materials.map((e) => e.toJson()).toList(),
        'annotations': annotations.map((e) => e.toJson()).toList(),
        'nextSteps': nextSteps,
        'nextStepsDone': nextStepsDone,
        'progress': progress.toJson(),
        'deleted': deleted,
        'createdAt': createdAt.toUtc().toIso8601String(),
        'updatedAt': updatedAt.toUtc().toIso8601String(),
      };

  factory Task.fromJson(Map<String, dynamic> json) => Task(
        id: json['id'] as String? ?? '',
        title: json['title'] as String? ?? '未命名任务',
        course: json['course'] as String?,
        dueAt: json['dueAt'] as String?,
        description: json['description'] as String? ?? '',
        materials: (json['materials'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(StudyMaterial.fromJson)
                .toList() ??
            const [],
        annotations: (json['annotations'] as List?)
                ?.whereType<Map<String, dynamic>>()
                .map(Annotation.fromJson)
                .toList() ??
            const [],
        nextSteps: (json['nextSteps'] as List?)?.whereType<String>().toList() ??
            const [],
        nextStepsDone:
            (json['nextStepsDone'] as List?)?.whereType<String>().toList() ??
                const [],
        progress: json['progress'] is Map<String, dynamic>
            ? Progress.fromJson(json['progress'] as Map<String, dynamic>)
            : Progress(note: '', updatedAt: DateTime.now().toUtc()),
        deleted: json['deleted'] as bool? ?? false,
        createdAt: _parseTime(json['createdAt']),
        updatedAt: _parseTime(json['updatedAt']),
      );
}

DateTime _parseTime(Object? value) {
  if (value is String) {
    return DateTime.tryParse(value)?.toUtc() ?? DateTime.fromMillisecondsSinceEpoch(0, isUtc: true);
  }
  return DateTime.fromMillisecondsSinceEpoch(0, isUtc: true);
}

enum DueTone { over, today, soon, later }

class DueInfo {
  const DueInfo({required this.text, required this.short, required this.tone});

  final String text;
  final String short;
  final DueTone tone;
}

/// 按本地自然日计算紧迫度；传入 now 便于测试与时区稳定。
DueInfo? dueInfo(String? dueAt, {DateTime? now}) {
  final raw = (dueAt ?? '').trim();
  if (raw.isEmpty) return null;
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(raw);
  if (match == null) return null;
  final year = int.parse(match.group(1)!);
  final month = int.parse(match.group(2)!);
  final day = int.parse(match.group(3)!);
  // 用 UTC 日期做差，避开夏令时与 23/25 小时日导致的 off-by-one。
  final date = DateTime.utc(year, month, day);
  if (date.year != year || date.month != month || date.day != day) return null;

  final current = now ?? DateTime.now();
  final today = DateTime.utc(current.year, current.month, current.day);
  final days = date.difference(today).inDays;
  if (days < 0) {
    return DueInfo(text: '已过期 ${-days} 天', short: '已过期', tone: DueTone.over);
  }
  if (days == 0) return const DueInfo(text: '今天截止', short: '今天', tone: DueTone.today);
  if (days == 1) return const DueInfo(text: '明天截止', short: '明天', tone: DueTone.soon);
  if (days <= 3) {
    return DueInfo(text: '$days 天后截止', short: '$days 天', tone: DueTone.soon);
  }
  return DueInfo(
    text: '$month 月 $day 日截止',
    short: '$month/$day',
    tone: DueTone.later,
  );
}

/// 今天的本地自然日，作为截止日期的默认值与测试基准。
String todayYmd({DateTime? now}) {
  final d = now ?? DateTime.now();
  return '${d.year.toString().padLeft(4, '0')}-'
      '${d.month.toString().padLeft(2, '0')}-'
      '${d.day.toString().padLeft(2, '0')}';
}
