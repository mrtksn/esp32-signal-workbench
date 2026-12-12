cmake_minimum_required(VERSION 3.16)
set(COMPONENTS main)
# The app's version (in its image header, which the page reads before flashing) matches FIRMWARE in main/signalbench.c.
set(PROJECT_VER "2.2")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(signal_workbench)
