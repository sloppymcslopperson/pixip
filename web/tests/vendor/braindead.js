// @ts-check

/** The place where the test display will be rendered */
let current_test_root = document.querySelector("#braindead_testroot")
/** Displayed at the top of the testing display */
let main_title_text = "Braindead Tests"
const NO_SHOW = "bd_no_show"

/**
 * Global test counts. Lives at the top so that any new
 * runs refresh appropriately. Set on globalThis so that
 * tooling and whatnot can properly access the final
 * counts if need be
 * 
 * @type {TestCounts | null}
 * */
globalThis.global_test_counts = null

/**
 * Allows the user to change where the test display is shown
 * @param {Element} newroot 
 */
export function change_current_test_root(newroot) {
    current_test_root = newroot
}

/**
 * Changes what's displayed at the top of the testing display
 * @param {string} newtext 
 */
export function change_main_title_text(newtext) {
    main_title_text = newtext
}

/**
 * 
 * @param {string} elemname
 * @param {string} the_class
 * @param {string | undefined} text
 * 
 * @returns {HTMLElement}
 * 
 * */
function __make_elem(elemname, the_class, text) {

    let elem = document.createElement(elemname)
    elem.classList.add(the_class)
    if (text === undefined) {
        elem.textContent = "undefined"
    } else {
        elem.textContent = text
    }
    return elem

}

/**
 * 
 * Used by the 'show' functions to create the base for their
 * result display
 * 
 * @param {string} passfail
 * @param {string} testname
 * @param {string} asserttype
 * @param {string | undefined} expected
 * @param {string | undefined} gotten
 * @param {string | undefined} comment
 * 
 * @returns {Element}
 * 
 * */
function gen_response(passfail, testname, asserttype, expected, gotten, comment) {
    let report_elem = document.createElement("li")
    let report_ul = document.createElement("ul")
    report_elem.classList.add("bd_assertresult")

    report_elem.insertAdjacentElement("beforeend", report_ul)

    report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_passfail", passfail))

    report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_testname", testname))

    if (asserttype != "bd_no_show") {
        report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_asserttype", asserttype))

    }

    if (expected != "bd_no_show") {
        report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_resultexpected", inspect(expected)))

    }
    if (gotten != "bd_no_show") {
        report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_resultgotten", inspect(gotten)))
    }
    if (comment && gotten != "bd_no_show") {
        report_ul.insertAdjacentElement("beforeend", __make_elem("li", "bd_assertcomment", comment))
    }

    return report_elem
}

/**
 * @param {Element | null} root_node
 * @param {string} testname
 * @param {string} asserttype
 * @param {any} expected
 * @param {any} gotten
 * @param {string | undefined} comment
 * 
 * */
function show_success(root_node, testname, asserttype, expected, gotten, comment) {
    let elem = gen_response("PASS!", testname, asserttype, expected, gotten, comment)
    elem.classList.add("bd_success")
    root_node?.insertAdjacentElement("beforeend", elem)
}

/**
 * @param {Element | null} root_node
 * @param {string} testname
 * @param {string} asserttype
 * @param {string} expected
 * @param {string} gotten
 * @param {string | undefined} comment
 * 
 * */
function show_failure(root_node, testname, asserttype, expected, gotten, comment) {
    let elem = gen_response("FAILURE!", testname, asserttype, expected, gotten, comment)
    elem.classList.add("bd_failure")
    root_node?.insertAdjacentElement("beforeend", elem)
}

/**
 * @param {Element | null} root_node
 * @param {string} testname
 * @param {any} thrown
 * 
 * */
function show_error(root_node, testname, thrown) {
    let elem = null

    if (thrown instanceof Error) {
        elem = gen_response("ERROR!", testname, NO_SHOW, NO_SHOW, NO_SHOW, NO_SHOW)
        elem.classList.add("bd_failure")
        elem.classList.add("bd_error")
        let assertlist = /** @type {Element} */ (elem.firstChild)
        let error = thrown
        let messageline_elem = document.createElement("li")
        messageline_elem.classList.add("bd_errormessage")
        messageline_elem.textContent = error.message
        assertlist?.insertAdjacentElement("beforeend", messageline_elem)

        let stacktrace_elem = document.createElement("li")
        stacktrace_elem.classList.add("bd_stacktrace")
        assertlist.insertAdjacentElement("beforeend", stacktrace_elem)


        let stacktrace_details = document.createElement("details")
        let stacktrace_summ = document.createElement("summary")
        stacktrace_summ.textContent = "Stack Trace"

        let tracelist_elem = document.createElement("ul")
        tracelist_elem.classList.add("bd_tracelist")
        stacktrace_details.insertAdjacentElement("beforeend", tracelist_elem)


        let lines = error.stack?.split('\n').map(line => line.trim()) || [];

        for (let line of lines) {
            let lineelem = document.createElement("li")
            lineelem.textContent = line
            tracelist_elem.insertAdjacentElement("beforeend", lineelem)
        }

        stacktrace_details.insertAdjacentElement("beforeend", stacktrace_summ)
        stacktrace_elem.insertAdjacentElement("beforeend", stacktrace_details)

    } else {
        elem = gen_response("ERROR!", testname, NO_SHOW, NO_SHOW, thrown, NO_SHOW)
        elem.classList.add("bd_failure")
        elem.classList.add("bd_error")
    }

    if (elem) {
        root_node?.insertAdjacentElement("beforeend", elem)
    } else {
        // yes, technically unreachable. But, as Whitney
        // Houston said, "impossible things happen every day"
        let thingy = document.createElement("li")
        thingy.textContent = "ERROR! Unknown Throwable"
        root_node?.insertAdjacentElement("beforeend", thingy)
    }
}

/**
 * Counts the tests in the program. When given
 * a global_tracker, will update that in step. 
 */
class TestCounts {
    /**
     * 
     * @param {Element | undefined | null} [status_root]
     * @param {TestCounts | undefined | null} [global_tracker]
     */
    constructor(status_root, global_tracker) {
        this.success = 0
        this.fail = 0
        this.started = 0
        this.empty = 0
        this.global_tracker = global_tracker

        this.test_count_elem = document.createElement("span")
        this.test_count_elem.classList.add("bd_test_count")
        this.test_success_count_elem = document.createElement("span")
        this.test_success_count_elem.classList.add("bd_test_success_count")
        this.test_fail_count_elem = document.createElement("span")
        this.test_fail_count_elem.classList.add("bd_test_fail_count")
        this.test_in_flight_count_elem = document.createElement("span")
        this.test_in_flight_count_elem.classList.add("bd_test_in_flight_count")
        this.counts_root = document.createElement("div")
        this.counts_root.classList.add("bd_assertcounts")
        this.counts_root.insertAdjacentElement("beforeend", this.test_count_elem)
        this.counts_root.insertAdjacentText("beforeend", " ")
        this.counts_root.insertAdjacentElement("beforeend", this.test_success_count_elem)
        this.counts_root.insertAdjacentText("beforeend", " ")
        this.counts_root.insertAdjacentElement("beforeend", this.test_fail_count_elem)
        this.counts_root.insertAdjacentText("beforeend", " ")
        this.counts_root.insertAdjacentElement("beforeend", this.test_in_flight_count_elem)
        status_root?.insertAdjacentElement("beforeend", this.counts_root)
    }

    get finished() {
        return this.success + this.fail
    }

    get in_flight() {
        return this.started - this.finished - this.empty
    }

    get is_done() {
        return this.started != 0 && this.in_flight === 0
    }

    /**
     * 
     * @param {boolean} passes 
     */
    inc_test_count(passes) {
        if (passes) {
            this.success += 1
        } else {
            this.fail += 1
        }
        this.global_tracker?.inc_test_count(passes)
        this.render_test_counts()
    }

    inc_tests_started() {
        this.started += 1
        this.global_tracker?.inc_tests_started()
        this.render_test_counts()
    }

    inc_tests_empty() {
        this.empty += 1
        this.global_tracker?.inc_tests_empty()
        this.render_test_counts()
    }



    render_test_counts() {
        let total_elem = this.test_count_elem
        let success_elem = this.test_success_count_elem
        let fail_elem = this.test_fail_count_elem
        let inflight_elem = this.test_in_flight_count_elem
        let actualtotal = this.success + this.fail

        total_elem.textContent = `Tests: ${actualtotal}`
        success_elem.textContent = `Passing: ${this.success}`
        inflight_elem.textContent = `In Flight: ${this.in_flight}`
        fail_elem.textContent = `Failing: ${this.fail}`

    }
}

class Asserts {

    /**
     * 
     * @param {string} testname 
     * @param {Element} testroot 
     */
    constructor(testname, testroot) {
        this.testname = testname
        this.testroot = testroot
        this.thistestroot = document.createElement("li")
        let testnametitle = document.createElement("h3")
        testnametitle.textContent = testname
        this.thistestroot.insertAdjacentElement("beforeend", testnametitle)
        this.thistestroot.classList.add("bd_test")
        this.testlist = document.createElement("ul")
        this.thistestroot.insertAdjacentElement("beforeend", this.testlist)
        this.testroot.insertAdjacentElement("beforeend", this.thistestroot)
        this.has_asserted = false
        this.has_failure = false
        this.has_error = false
    }

    /**
     * Compares a and b using ===
     * 
     * @param {any} a 
     * @param {any} b 
     * @param {string} [comment]
     * @returns {boolean}
     */
    are_js_equal(a, b, comment) {
        this.has_asserted = true
        if (a === b) {
            show_success(this.testlist, this.testname, "JS Equality", a, b, comment)
            return true
        } else {
            this.has_failure = true
            show_failure(this.testlist, this.testname, "JS Equality", a, b, comment)
            return false
        }
    }

    /**
     * Compares a and b via a deep equality check
     * 
     * @param {any} a 
     * @param {any} b 
     * @param {string} [comment]
     * @returns {boolean}
     */
    are_equal(a, b, comment) {
        this.has_asserted = true
        if (fast_deep_equal(a, b)) {
            show_success(this.testlist, this.testname, "Equality", a, b, comment)
            return true
        } else {
            this.has_failure = true
            show_failure(this.testlist, this.testname, "Equality", a, b, comment)
            return false
        }

    }

    /**
     * Checks if a is considered truthy by an if statement
     * 
     * @param {any} a 
     * @param {string} [comment]
     * @returns {boolean}
     */
    is_truthy(a, comment) {
        this.has_asserted = true
        if (a) {
            show_success(this.testlist, this.testname, "Truthiness", NO_SHOW, a, comment)
            return true
        } else {
            this.has_failure = true
            show_failure(this.testlist, this.testname, "Truthiness", "Something truthy", a, comment)
            return false
        }
    }

    /**
     * Checks if a is considered falsy by an if statement
     * 
     * @param {any} a 
     * @param {string} [comment]
     * @returns {boolean}
     */
    is_falsy(a, comment) {
        this.has_asserted = true
        if (!a) {
            show_success(this.testlist, this.testname, "Falsiness", NO_SHOW, a, comment)
            return true
        } else {
            this.has_failure = true
            show_failure(this.testlist, this.testname, "Falsiness", NO_SHOW, a, comment)
            return false
        }
    }

    /**
     * Checks if object is considered an instanceof a_class
     * 
     * @param {any} a_class 
     * @param {any} a 
     * @param {string} [comment]
     * @returns {boolean}
     */
    is_instanceof(a_class, a, comment) {
        this.has_asserted = true
        let classname = a_class?.name
        if (!classname) {
            show_failure(this.testlist, this.testname, "Typing", "A class constructor", a_class, comment)
            return false
        }
        if (a instanceof a_class) {
            show_success(this.testlist, this.testname, "Instance Of", classname, a?.constructor?.name ?? String(a), comment)
            return true
        } else {
            this.has_failure = true;
            show_failure(this.testlist, this.testname, "Instance Of", classname, a?.constructor?.name ?? String(a), comment)
            return false

        }
    }

    /**
     * 
     * Checks if typeof for primitive a is the typestring
     * 
     * @param {string} typestring 
     * @param {any} a 
     * @param {string} [comment]
     * @returns {boolean}
     */
    is_typeof(typestring, a, comment) {
        this.has_asserted = true
        if (typeof a === typestring) {
            show_success(this.testlist, this.testname, "Type Of", typestring, typeof a, comment)
            return true
        } else {
            this.has_failure = true;
            show_failure(this.testlist, this.testname, "Type Of", typestring, typeof a, comment)
            return false

        }

    }


    /** Wraps up a test and sets its end status */
    __finalize() {
        if (this.has_error) {
            this.thistestroot.classList.add("bd_test_errored")
        } else if (this.has_failure) {
            this.thistestroot.classList.add("bd_test_failed")
        } else if (this.has_asserted) {
            this.thistestroot.classList.add("bd_test_succeeded")
        } else {
            this.thistestroot.classList.add("bd_test_empty")
        }

    }

}

export default class TestGroup {

    /**
     * Builds a test group using the provided name, and an optional
     * testroot (using the value of current_test_root if not provided).
     * 
     * Once initialized, any tests that are registered are ran
     * immediately, and their results are added to the DOM.
     * 
     * @param {string} groupname 
     * @param {Element} [testroot] 
     */
    constructor(groupname, testroot) {
        this.groupname = groupname
        this.testroot = testroot || current_test_root
        if (globalThis.global_test_counts == null) {
            let bigtitleelem = document.createElement("h1")
            bigtitleelem.id = "bd_main_title"
            bigtitleelem.textContent = main_title_text
            this.testroot?.insertAdjacentElement("beforeend", bigtitleelem)
            globalThis.global_test_counts = new TestCounts(this.testroot)
            globalThis.global_test_counts.counts_root.id = "bd_global_counts"
        }
        let grouproot = document.createElement("div")
        this.testlist = document.createElement("ul")
        grouproot.classList.add("bd_group")
        this.grouproot = grouproot
        this.title_elem = document.createElement("h2")
        this.title_elem.textContent = groupname
        this.grouproot.insertAdjacentElement("beforeend", this.title_elem)

        this.testcounts = new TestCounts(this.grouproot, globalThis.global_test_counts)

        this.grouproot.insertAdjacentElement("beforeend", this.testlist)
        this.testroot?.insertAdjacentElement("beforeend", grouproot)
    }


    /**
     * Registers a test and runs it immediately. 
     * 
     * @param {string} testname 
     * @param {(arg0: Asserts) => any} fn 
     */
    async test(testname, fn) {
        let asserts = new Asserts(testname, this.testlist)
        this.testcounts.inc_tests_started()

        try {
            await fn(asserts)
            if (asserts.has_asserted) {
                this.testcounts.inc_test_count(!asserts.has_failure)
            } else {
                this.testcounts.inc_tests_empty()

            }
        } catch (e) {
            if (e instanceof Error) {
                show_error(asserts.testlist, testname, e)
            } else {
                show_error(asserts.testlist, testname, e || "Unknown Thrown")
            }
            asserts.has_error = true
            this.testcounts.inc_test_count(false)
        }
        asserts.__finalize()

    }


    /**
     * Registers a test and runs it immediately. If the test
     * doesn't throw, or if it throws the wrong kind of error (or
     * a non-error), it marks the test as failed.
     * 
     * @param {string} testname 
     * @param {string} errortype 
     * @param {(arg0: Asserts) => any} fn 
     */
    async test_errors_out(testname, errortype, fn) {
        let asserts = new Asserts(testname, this.testlist)
        this.testcounts.inc_tests_started()
        try {
            await fn(asserts)
            show_failure(asserts.testlist, testname, "Throws Error", errortype, "null", NO_SHOW)
            asserts.has_failure = true
            this.testcounts.inc_test_count(false)
        } catch (e) {
            if (e instanceof Error) {
                if (errortype == e.name || errortype == "any") {
                    show_success(asserts.testlist, testname, "Errors Out", errortype, e.name, NO_SHOW)
                    if (asserts.has_asserted) {
                        this.testcounts.inc_test_count(!asserts.has_failure)
                    } else {
                        asserts.has_asserted = true
                        this.testcounts.inc_test_count(true)
                    }
                } else {
                    show_failure(asserts.testlist, testname, "Error Kind", errortype, e.name, NO_SHOW)
                    show_error(asserts.testlist, testname, e)
                    this.testcounts.inc_test_count(false)
                    asserts.thistestroot.classList.add("bd_test_errored")
                    asserts.has_error = true
                }
            } else {
                show_error(asserts.testlist, testname, e?.toString() || "Unknown Thrown")
                this.testcounts.inc_test_count(false)
                asserts.has_error = true
            }

        }
        asserts.__finalize()

    }


}

/*
    Do not edit anything manually past this point. These are 
    in-line dependencies copied from source/builds and slightly
    reformatted, and might be replaced at any time with a newer
    version copied in the same way.
*/

/* BEGIN VENDORED */


// ---------------------------------------------------------------------------
// fast_deep_equal adapted from fast-deep-equal by Evgeny Poberezkin
// https://github.com/epoberezkin/fast-deep-equal
//
// MIT License
//
// Copyright (c) 2017 Evgeny Poberezkin
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// ---------------------------------------------------------------------------

var envHasBigInt64Array = typeof BigInt64Array !== 'undefined';
var objectPrototype = Object.prototype;
var hasOwnProperty = objectPrototype.hasOwnProperty;

/**
 * 
 * @param {any} a 
 * @param {any} b 
 * @returns {boolean}
 */
function fast_deep_equal(a, b) {
    if (a === b) return true;

    if (a && b && typeof a == 'object' && typeof b == 'object') {
        if (a.constructor !== b.constructor) return false;

        var length, i, keys;
        if (Array.isArray(a)) {
            length = a.length;
            if (length != b.length) return false;
            for (i = length; i-- !== 0;)
                if (!fast_deep_equal(a[i], b[i])) return false;
            return true;
        }


        if ((a instanceof Map) && (b instanceof Map)) {
            if (a.size !== b.size) return false;
            for (i of a.entries())
                if (!b.has(i[0])) return false;
            for (i of a.entries())
                if (!fast_deep_equal(i[1], b.get(i[0]))) return false;
            return true;
        }

        if ((a instanceof Set) && (b instanceof Set)) {
            if (a.size !== b.size) return false;
            for (i of a.values())
                if (!b.has(i)) return false;
            return true;
        }

        if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
            // @ts-ignore
            length = a.length;
            // @ts-ignore
            if (length != b.length) return false;
            for (i = length; i-- !== 0;)
                // @ts-ignore
                if (a[i] !== b[i]) return false;
            return true;
        }


        if (a.constructor === RegExp) return a.source === b.source && a.flags === b.flags;
        if (a.valueOf !== objectPrototype.valueOf && typeof a.valueOf == 'function' && typeof b.valueOf == 'function') return a.valueOf() === b.valueOf();
        if (a.toString !== objectPrototype.toString && typeof a.toString == 'function' && typeof b.toString == 'function') return a.toString() === b.toString();

        keys = Object.keys(a);
        length = keys.length;
        if (length !== Object.keys(b).length) return false;

        for (i = length; i-- !== 0;)
            if (!hasOwnProperty.call(b, keys[i])) return false;

        for (i = length; i-- !== 0;) {
            var key = keys[i];

            if (!fast_deep_equal(a[key], b[key])) return false;
        }

        return true;
    }

    // true if both NaN, false otherwise
    return a !== a && b !== b;
};


/*
 * (The MIT License)
 * 
 * Copyright (c) 2011-2013 Jake Luer jake@alogicalparadox.com
 * 
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
 * 
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
 * 
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

// loupe-3.2.1/src/helpers.ts
var ansiColors = {
    bold: ["1", "22"],
    dim: ["2", "22"],
    italic: ["3", "23"],
    underline: ["4", "24"],
    // 5 & 6 are blinking
    inverse: ["7", "27"],
    hidden: ["8", "28"],
    strike: ["9", "29"],
    // 10-20 are fonts
    // 21-29 are resets for 1-9
    black: ["30", "39"],
    red: ["31", "39"],
    green: ["32", "39"],
    yellow: ["33", "39"],
    blue: ["34", "39"],
    magenta: ["35", "39"],
    cyan: ["36", "39"],
    white: ["37", "39"],
    brightblack: ["30;1", "39"],
    brightred: ["31;1", "39"],
    brightgreen: ["32;1", "39"],
    brightyellow: ["33;1", "39"],
    brightblue: ["34;1", "39"],
    brightmagenta: ["35;1", "39"],
    brightcyan: ["36;1", "39"],
    brightwhite: ["37;1", "39"],
    grey: ["90", "39"]
};
var styles = {
    special: "cyan",
    number: "yellow",
    bigint: "yellow",
    boolean: "yellow",
    undefined: "grey",
    null: "bold",
    string: "green",
    symbol: "green",
    date: "magenta",
    regexp: "red"
};
var truncator = "\u2026";
function colorise(value, styleType) {
    const color = ansiColors[styles[styleType]] || ansiColors[styleType] || "";
    if (!color) {
        return String(value);
    }
    return `\x1B[${color[0]}m${String(value)}\x1B[${color[1]}m`;
}
function normaliseOptions({
    showHidden = false,
    depth = 2,
    colors = false,
    customInspect = true,
    showProxy = false,
    maxArrayLength = Infinity,
    breakLength = Infinity,
    seen = [],
    // eslint-disable-next-line no-shadow
    truncate: truncate2 = Infinity,
    stylize = String
} = {}, inspect2) {
    const options = {
        showHidden: Boolean(showHidden),
        depth: Number(depth),
        colors: Boolean(colors),
        customInspect: Boolean(customInspect),
        showProxy: Boolean(showProxy),
        maxArrayLength: Number(maxArrayLength),
        breakLength: Number(breakLength),
        truncate: Number(truncate2),
        seen,
        inspect: inspect2,
        stylize
    };
    if (options.colors) {
        // @ts-ignore
        options.stylize = colorise;
    }
    return options;
}
function isHighSurrogate(char) {
    return char >= "\uD800" && char <= "\uDBFF";
}
function truncate(string, length, tail = truncator) {
    string = String(string);
    const tailLength = tail.length;
    const stringLength = string.length;
    if (tailLength > length && stringLength > tailLength) {
        return tail;
    }
    if (stringLength > length && stringLength > tailLength) {
        let end = length - tailLength;
        if (end > 0 && isHighSurrogate(string[end - 1])) {
            end = end - 1;
        }
        return `${string.slice(0, end)}${tail}`;
    }
    return string;
}
function inspectList(list, options, inspectItem, separator = ", ") {
    inspectItem = inspectItem || options.inspect;
    const size = list.length;
    if (size === 0) return "";
    const originalLength = options.truncate;
    let output = "";
    let peek = "";
    let truncated = "";
    for (let i = 0; i < size; i += 1) {
        const last = i + 1 === list.length;
        const secondToLast = i + 2 === list.length;
        truncated = `${truncator}(${list.length - i})`;
        const value = list[i];
        options.truncate = originalLength - output.length - (last ? 0 : separator.length);
        const string = peek || inspectItem(value, options) + (last ? "" : separator);
        const nextLength = output.length + string.length;
        const truncatedLength = nextLength + truncated.length;
        if (last && nextLength > originalLength && output.length + truncated.length <= originalLength) {
            break;
        }
        if (!last && !secondToLast && truncatedLength > originalLength) {
            break;
        }
        peek = last ? "" : inspectItem(list[i + 1], options) + (secondToLast ? "" : separator);
        if (!last && secondToLast && truncatedLength > originalLength && nextLength + peek.length > originalLength) {
            break;
        }
        output += string;
        if (!last && !secondToLast && nextLength + peek.length >= originalLength) {
            truncated = `${truncator}(${list.length - i - 1})`;
            break;
        }
        truncated = "";
    }
    return `${output}${truncated}`;
}
function quoteComplexKey(key) {
    if (key.match(/^[a-zA-Z_][a-zA-Z_0-9]*$/)) {
        return key;
    }
    return JSON.stringify(key).replace(/'/g, "\\'").replace(/\\"/g, '"').replace(/(^"|"$)/g, "'");
}
function inspectProperty([key, value], options) {
    options.truncate -= 2;
    if (typeof key === "string") {
        key = quoteComplexKey(key);
    } else if (typeof key !== "number") {
        key = `[${options.inspect(key, options)}]`;
    }
    options.truncate -= key.length;
    value = options.inspect(value, options);
    return `${key}: ${value}`;
}

// loupe-3.2.1/src/array.ts
function inspectArray(array, options) {
    const nonIndexProperties = Object.keys(array).slice(array.length);
    if (!array.length && !nonIndexProperties.length) return "[]";
    options.truncate -= 4;
    const listContents = inspectList(array, options);
    options.truncate -= listContents.length;
    let propertyContents = "";
    if (nonIndexProperties.length) {
        propertyContents = inspectList(
            nonIndexProperties.map((key) => [key, array[key]]),
            options,
            inspectProperty
        );
    }
    return `[ ${listContents}${propertyContents ? `, ${propertyContents}` : ""} ]`;
}

// loupe-3.2.1/src/typedarray.ts
var getArrayName = (array) => {
    // @ts-ignore
    if (typeof Buffer === "function" && array instanceof Buffer) {
        return "Buffer";
    }
    if (array[Symbol.toStringTag]) {
        return array[Symbol.toStringTag];
    }
    return array.constructor.name;
};
function inspectTypedArray(array, options) {
    const name = getArrayName(array);
    options.truncate -= name.length + 4;
    const nonIndexProperties = Object.keys(array).slice(array.length);
    if (!array.length && !nonIndexProperties.length) return `${name}[]`;
    let output = "";
    for (let i = 0; i < array.length; i++) {
        const string = `${options.stylize(truncate(array[i], options.truncate), "number")}${i === array.length - 1 ? "" : ", "}`;
        options.truncate -= string.length;
        if (array[i] !== array.length && options.truncate <= 3) {
            output += `${truncator}(${array.length - array[i] + 1})`;
            break;
        }
        output += string;
    }
    let propertyContents = "";
    if (nonIndexProperties.length) {
        propertyContents = inspectList(
            nonIndexProperties.map((key) => [key, array[key]]),
            options,
            inspectProperty
        );
    }
    return `${name}[ ${output}${propertyContents ? `, ${propertyContents}` : ""} ]`;
}

// loupe-3.2.1/src/date.ts
function inspectDate(dateObject, options) {
    const stringRepresentation = dateObject.toJSON();
    if (stringRepresentation === null) {
        return "Invalid Date";
    }
    const split = stringRepresentation.split("T");
    const date = split[0];
    return options.stylize(`${date}T${truncate(split[1], options.truncate - date.length - 1)}`, "date");
}

// loupe-3.2.1/src/function.ts
function inspectFunction(func, options) {
    const functionType = func[Symbol.toStringTag] || "Function";
    const name = func.name;
    if (!name) {
        return options.stylize(`[${functionType}]`, "special");
    }
    return options.stylize(`[${functionType} ${truncate(name, options.truncate - 11)}]`, "special");
}

// loupe-3.2.1/src/map.ts
function inspectMapEntry([key, value], options) {
    options.truncate -= 4;
    key = options.inspect(key, options);
    options.truncate -= key.length;
    value = options.inspect(value, options);
    return `${key} => ${value}`;
}
function mapToEntries(map) {
    const entries = [];
    map.forEach((value, key) => {
        entries.push([key, value]);
    });
    return entries;
}
function inspectMap(map, options) {
    if (map.size === 0) return "Map{}";
    options.truncate -= 7;
    return `Map{ ${inspectList(mapToEntries(map), options, inspectMapEntry)} }`;
}

// loupe-3.2.1/src/number.ts
var isNaN = Number.isNaN || ((i) => i !== i);
function inspectNumber(number, options) {
    if (isNaN(number)) {
        return options.stylize("NaN", "number");
    }
    if (number === Infinity) {
        return options.stylize("Infinity", "number");
    }
    if (number === -Infinity) {
        return options.stylize("-Infinity", "number");
    }
    if (number === 0) {
        return options.stylize(1 / number === Infinity ? "+0" : "-0", "number");
    }
    return options.stylize(truncate(String(number), options.truncate), "number");
}

// loupe-3.2.1/src/bigint.ts
function inspectBigInt(number, options) {
    let nums = truncate(number.toString(), options.truncate - 1);
    if (nums !== truncator) nums += "n";
    return options.stylize(nums, "bigint");
}

// loupe-3.2.1/src/regexp.ts
function inspectRegExp(value, options) {
    const flags = value.toString().split("/")[2];
    const sourceLength = options.truncate - (2 + flags.length);
    const source = value.source;
    return options.stylize(`/${truncate(source, sourceLength)}/${flags}`, "regexp");
}

// loupe-3.2.1/src/set.ts
function arrayFromSet(set) {
    const values = [];
    set.forEach((value) => {
        values.push(value);
    });
    return values;
}
function inspectSet(set, options) {
    if (set.size === 0) return "Set{}";
    options.truncate -= 7;
    return `Set{ ${inspectList(arrayFromSet(set), options)} }`;
}

// loupe-3.2.1/src/string.ts
var stringEscapeChars = new RegExp(
    "['\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u0600-\\u0604\\u070f\\u17b4\\u17b5\\u200c-\\u200f\\u2028-\\u202f\\u2060-\\u206f\\ufeff\\ufff0-\\uffff]",
    "g"
);
var escapeCharacters = {
    "\b": "\\b",
    "	": "\\t",
    "\n": "\\n",
    "\f": "\\f",
    "\r": "\\r",
    "'": "\\'",
    "\\": "\\\\"
};
var hex = 16;
var unicodeLength = 4;
function escape(char) {
    return escapeCharacters[char] || `\\u${`0000${char.charCodeAt(0).toString(hex)}`.slice(-unicodeLength)}`;
}
function inspectString(string, options) {
    if (stringEscapeChars.test(string)) {
        string = string.replace(stringEscapeChars, escape);
    }
    return options.stylize(`'${truncate(string, options.truncate - 2)}'`, "string");
}

// loupe-3.2.1/src/symbol.ts
function inspectSymbol(value) {
    if ("description" in Symbol.prototype) {
        return value.description ? `Symbol(${value.description})` : "Symbol()";
    }
    return value.toString();
}

// loupe-3.2.1/src/promise.ts
var getPromiseValue = () => "Promise{\u2026}";
var promise_default = getPromiseValue;

// loupe-3.2.1/src/object.ts
function inspectObject(object, options) {
    const properties = Object.getOwnPropertyNames(object);
    const symbols = Object.getOwnPropertySymbols ? Object.getOwnPropertySymbols(object) : [];
    if (properties.length === 0 && symbols.length === 0) {
        return "{}";
    }
    options.truncate -= 4;
    options.seen = options.seen || [];
    if (options.seen.includes(object)) {
        return "[Circular]";
    }
    options.seen.push(object);
    const propertyContents = inspectList(
        properties.map((key) => [key, object[key]]),
        options,
        inspectProperty
    );
    const symbolContents = inspectList(
        symbols.map((key) => [key, object[key]]),
        options,
        inspectProperty
    );
    options.seen.pop();
    let sep = "";
    if (propertyContents && symbolContents) {
        sep = ", ";
    }
    return `{ ${propertyContents}${sep}${symbolContents} }`;
}

// loupe-3.2.1/src/class.ts
var toStringTag = typeof Symbol !== "undefined" && Symbol.toStringTag ? Symbol.toStringTag : false;
function inspectClass(value, options) {
    let name = "";
    // @ts-ignore
    if (toStringTag && toStringTag in value) {
        // @ts-ignore
        name = value[toStringTag];
    }
    name = name || value.constructor.name;
    if (!name || name === "_class") {
        name = "<Anonymous Class>";
    }
    options.truncate -= name.length;
    return `${name}${inspectObject(value, options)}`;
}

// loupe-3.2.1/src/arguments.ts
function inspectArguments(args, options) {
    if (args.length === 0) return "Arguments[]";
    options.truncate -= 13;
    return `Arguments[ ${inspectList(args, options)} ]`;
}

// loupe-3.2.1/src/error.ts
var errorKeys = [
    "stack",
    "line",
    "column",
    "name",
    "message",
    "fileName",
    "lineNumber",
    "columnNumber",
    "number",
    "description",
    "cause"
];
function inspectObject2(error, options) {
    const properties = Object.getOwnPropertyNames(error).filter((key) => errorKeys.indexOf(key) === -1);
    const name = error.name;
    options.truncate -= name.length;
    let message = "";
    if (typeof error.message === "string") {
        message = truncate(error.message, options.truncate);
    } else {
        properties.unshift("message");
    }
    message = message ? `: ${message}` : "";
    options.truncate -= message.length + 5;
    options.seen = options.seen || [];
    if (options.seen.includes(error)) {
        return "[Circular]";
    }
    options.seen.push(error);
    const propertyContents = inspectList(
        properties.map((key) => [key, error[key]]),
        options,
        inspectProperty
    );
    return `${name}${message}${propertyContents ? ` { ${propertyContents} }` : ""}`;
}

// loupe-3.2.1/src/html.ts
function inspectAttribute([key, value], options) {
    options.truncate -= 3;
    if (!value) {
        return `${options.stylize(String(key), "yellow")}`;
    }
    return `${options.stylize(String(key), "yellow")}=${options.stylize(`"${value}"`, "string")}`;
}
function inspectNodeCollection(collection, options) {
    return inspectList(collection, options, inspectNode, "\n");
}
function inspectNode(node, options) {
    switch (node.nodeType) {
        case 1:
            return inspectHTML(node, options);
        case 3:
            return options.inspect(node.data, options);
        default:
            return options.inspect(node, options);
    }
}
function inspectHTML(element, options) {
    const properties = element.getAttributeNames();
    const name = element.tagName.toLowerCase();
    const head = options.stylize(`<${name}`, "special");
    const headClose = options.stylize(`>`, "special");
    const tail = options.stylize(`</${name}>`, "special");
    options.truncate -= name.length * 2 + 5;
    let propertyContents = "";
    if (properties.length > 0) {
        propertyContents += " ";
        propertyContents += inspectList(
            properties.map((key) => [key, element.getAttribute(key)]),
            options,
            inspectAttribute,
            " "
        );
    }
    options.truncate -= propertyContents.length;
    const truncate2 = options.truncate;
    let children = inspectNodeCollection(element.children, options);
    if (children && children.length > truncate2) {
        children = `${truncator}(${element.children.length})`;
    }
    return `${head}${propertyContents}${headClose}${children}${tail}`;
}

// loupe-3.2.1/src/index.ts
var symbolsSupported = typeof Symbol === "function" && typeof Symbol.for === "function";
var chaiInspect = symbolsSupported ? /* @__PURE__ */ Symbol.for("chai/inspect") : "@@chai/inspect";
var nodeInspect = /* @__PURE__ */ Symbol.for("nodejs.util.inspect.custom");
var constructorMap = /* @__PURE__ */ new WeakMap();
var stringTagMap = {};
var baseTypesMap = {
    undefined: (value, options) => options.stylize("undefined", "undefined"),
    null: (value, options) => options.stylize("null", "null"),
    boolean: (value, options) => options.stylize(String(value), "boolean"),
    Boolean: (value, options) => options.stylize(String(value), "boolean"),
    number: inspectNumber,
    Number: inspectNumber,
    bigint: inspectBigInt,
    BigInt: inspectBigInt,
    string: inspectString,
    String: inspectString,
    function: inspectFunction,
    Function: inspectFunction,
    symbol: inspectSymbol,
    // A Symbol polyfill will return `Symbol` not `symbol` from typedetect
    Symbol: inspectSymbol,
    Array: inspectArray,
    Date: inspectDate,
    Map: inspectMap,
    Set: inspectSet,
    RegExp: inspectRegExp,
    Promise: promise_default,
    // WeakSet, WeakMap are totally opaque to us
    WeakSet: (value, options) => options.stylize("WeakSet{\u2026}", "special"),
    WeakMap: (value, options) => options.stylize("WeakMap{\u2026}", "special"),
    Arguments: inspectArguments,
    Int8Array: inspectTypedArray,
    Uint8Array: inspectTypedArray,
    Uint8ClampedArray: inspectTypedArray,
    Int16Array: inspectTypedArray,
    Uint16Array: inspectTypedArray,
    Int32Array: inspectTypedArray,
    Uint32Array: inspectTypedArray,
    Float32Array: inspectTypedArray,
    Float64Array: inspectTypedArray,
    Generator: () => "",
    DataView: () => "",
    ArrayBuffer: () => "",
    Error: inspectObject2,
    HTMLCollection: inspectNodeCollection,
    NodeList: inspectNodeCollection
};
var inspectCustom = (value, options, type, inspectFn) => {
    if (chaiInspect in value && typeof value[chaiInspect] === "function") {
        return value[chaiInspect](options);
    }
    if (nodeInspect in value && typeof value[nodeInspect] === "function") {
        return value[nodeInspect](options.depth, options, inspectFn);
    }
    if ("inspect" in value && typeof value.inspect === "function") {
        return value.inspect(options.depth, options);
    }
    if ("constructor" in value && constructorMap.has(value.constructor)) {
        return constructorMap.get(value.constructor)(value, options);
    }
    if (stringTagMap[type]) {
        return stringTagMap[type](value, options);
    }
    return "";
};
var toString = Object.prototype.toString;
function inspect(value, opts = {}) {
    const options = normaliseOptions(opts, inspect);
    const { customInspect } = options;
    let type = value === null ? "null" : typeof value;
    if (type === "object") {
        type = toString.call(value).slice(8, -1);
    }
    if (type in baseTypesMap) {
        return baseTypesMap[type](value, options);
    }
    if (customInspect && value) {
        const output = inspectCustom(value, options, type, inspect);
        if (output) {
            if (typeof output === "string") return output;
            return inspect(output, options);
        }
    }
    const proto = value ? Object.getPrototypeOf(value) : false;
    if (proto === Object.prototype || proto === null) {
        return inspectObject(value, options);
    }
    if (value && typeof HTMLElement === "function" && value instanceof HTMLElement) {
        return inspectHTML(value, options);
    }
    if ("constructor" in value) {
        if (value.constructor !== Object) {
            return inspectClass(value, options);
        }
        return inspectObject(value, options);
    }
    if (value === Object(value)) {
        return inspectObject(value, options);
    }
    // @ts-ignore
    return options.stylize(String(value), type);
}
function registerConstructor(constructor, inspector) {
    if (constructorMap.has(constructor)) {
        return false;
    }
    constructorMap.set(constructor, inspector);
    return true;
}
function registerStringTag(stringTag, inspector) {
    if (stringTag in stringTagMap) {
        return false;
    }
    stringTagMap[stringTag] = inspector;
    return true;
}
var custom = chaiInspect;
var index_default = inspect;

/* END VENDORED */

